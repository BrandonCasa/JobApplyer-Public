"""Focused integration test against a local page and installed Chromium."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from asyncio import CancelledError, run
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pydoll.browser.chromium import Chrome
from pydoll.exceptions import NoValidTabFound
from worker import (
    TARGET_SEMANTICS_SCRIPT,
    VERSION,
    BrowserWorker,
    StartupChrome,
    available_loopback_port,
)


class Fixture(BaseHTTPRequestHandler):
    frame_origin = ''

    def do_GET(self) -> None:
        if self.path.startswith('/custom'):
            overlay = '<div style="position:fixed;inset:0;z-index:9999;background:white"></div>' if self.path == '/custom-covered' else ''
            body = f'''<!doctype html><title>Custom application controls</title>
            <label for="resume">Resume</label><input id="resume" type="file" required style="display:none">
            <fieldset><label>Preferred Pronouns</label>
            <input id="pronouns" type="radio" name="pronouns" value="he/him" style="opacity:0;position:absolute">
            <label for="pronouns" style="display:block;width:200px;height:40px">He/Him</label></fieldset>
            <fieldset><label>Authorized to work?</label><input id="authorized" type="radio" name="authorized" value="yes">
            <label for="authorized">Yes</label></fieldset>
            <input id="unlabelled" type="radio" style="display:none">{overlay}'''.encode()
        elif self.path == '/frame':
            body = b'<!doctype html><label for="inside">Inside frame</label><input id="inside">'
        elif self.path == '/popup':
            body = b'<!doctype html><title>Popup fixture</title><button id="popup-action">Popup action</button>'
        elif self.path == '/second':
            body = b'<!doctype html><title>Second fixture</title><a href="/">Return</a>'
        elif self.path == '/stale':
            body = b'<!doctype html><title>Stale fixture</title><button id="next">Original</button><script>setTimeout(() => document.querySelector("#next").textContent="Changed", 1000)</script>'
        elif self.path == '/scroll':
            body = b'<!doctype html><title>Scroll fixture</title><button id="top">Top</button><div style="height:1800px"></div><button id="bottom">Bottom</button>'
        else:
            overlay = '<div id="overlay" style="position:fixed;inset:0;z-index:9999;background:white"></div>' if self.path == '/covered' else ''
            body = f'''<!doctype html><title>Worker fixture</title><p>Café résumé</p>
        <label for="answer">Answer</label><input id="answer" name="answer">
        <label for="verification">Verification code</label><input id="verification" name="verification_code" value="123456">
        <label for="choice">Choice</label><select id="choice"><option value="a">Alpha</option><option value="b">Beta</option></select>
        <button id="next" onclick="document.querySelector('#done').textContent='Done'">Next</button>
        <button id="open-popup" onclick="window.open('/popup')">Open popup</button>
        <p id="done"></p><div id="shadow-host"></div><iframe src="{self.frame_origin}/frame"></iframe>
        <script>document.querySelector('#shadow-host').attachShadow({{mode:'open'}}).innerHTML='<button id="shadow-button">Shadow</button>';</script>{overlay}'''.encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        del format, args


class WorkerIntegrationTest(unittest.TestCase):
    def test_start_waits_for_initial_page_without_restarting_browser(self) -> None:
        page = {'type': 'page', 'targetId': 'ready', 'url': 'about:blank'}
        extension = {'type': 'page', 'targetId': 'extension', 'url': 'chrome-extension://id/'}
        browser = StartupChrome()

        async def start_once(_headless: bool = False, **_kwargs: object) -> dict[str, str]:
            targets = await browser.get_targets()
            if not targets:
                raise NoValidTabFound()
            return {key: str(value) for key, value in targets[0].items()}

        with patch.object(Chrome, 'start', new=AsyncMock(side_effect=start_once)) as start, \
                patch.object(Chrome, 'get_targets', new=AsyncMock(side_effect=[[], [extension], [page], []])) as observe:
            self.assertEqual(run(browser.start()), page)
            start.assert_awaited_once()
            self.assertEqual(observe.await_count, 3)
            # Once startup finishes, an empty inventory is returned immediately.
            self.assertEqual(run(browser.get_targets()), [])
            self.assertEqual(observe.await_count, 4)

    def test_start_missing_page_remains_a_bounded_failure(self) -> None:
        browser = StartupChrome()

        async def start_once(**_kwargs: object) -> dict[str, str]:
            targets = await browser.get_targets()
            if not targets:
                raise NoValidTabFound()
            return {key: str(value) for key, value in targets[0].items()}

        clock = Mock()
        clock.time.side_effect = [0, 6]
        with patch.object(Chrome, 'start', new=AsyncMock(side_effect=start_once)) as start, \
                patch.object(Chrome, 'get_targets', new=AsyncMock(return_value=[])), \
                patch('worker.asyncio.get_running_loop', return_value=clock):
            with self.assertRaises(NoValidTabFound):
                run(browser.start())
            start.assert_awaited_once()

    def test_start_propagates_browser_errors_without_retrying_start(self) -> None:
        browser = StartupChrome()
        with patch.object(Chrome, 'start', new=AsyncMock(side_effect=RuntimeError('CDP unavailable'))) as start:
            with self.assertRaisesRegex(RuntimeError, 'CDP unavailable'):
                run(browser.start())
            start.assert_awaited_once()

    def test_cancelled_start_resets_target_wait_and_closes_worker_resources(self) -> None:
        browser = StartupChrome()
        worker = BrowserWorker()
        with tempfile.TemporaryDirectory() as profile, \
                patch('worker.StartupChrome', return_value=browser), \
                patch.object(Chrome, 'start', new=AsyncMock(side_effect=CancelledError())), \
                patch.object(Chrome, 'stop', new=AsyncMock()) as stop, \
                patch.object(Chrome, 'get_targets', new=AsyncMock(return_value=[])) as observe:
            with self.assertRaises(CancelledError):
                run(worker.start({'profileDir': profile, 'headless': True}))
            stop.assert_awaited_once()
            self.assertIsNone(worker.browser)
            self.assertIsNone(worker.tab)
            self.assertIsNone(worker.ledger)
            self.assertEqual(run(browser.get_targets()), [])
            observe.assert_awaited_once()

    def test_chooses_an_os_assigned_cdp_port(self) -> None:
        port = available_loopback_port()
        self.assertGreaterEqual(port, 1024)
        self.assertLessEqual(port, 65535)

    def test_re_resolves_a_transiently_detached_target_before_dispatch(self) -> None:
        semantics = {
            'tag': 'input', 'role': None, 'type': 'radio', 'label': 'Yes',
            'name': 'authorization', 'href': None, 'question': 'Authorized?',
            'value': 'yes', 'checked': False, 'required': True, 'disabled': False,
            'options': None, 'labelTarget': 'label:nth-of-type(1)',
        }

        class Element:
            def __init__(self, value: dict[str, Any] | None) -> None:
                self.value = value

            async def execute_script(
                self, script: str, *, return_by_value: bool
            ) -> dict[str, Any]:
                self.assert_script(script, return_by_value)
                return {'result': {'result': {'value': self.value}}}

            def assert_script(self, script: str, return_by_value: bool) -> None:
                assert script == TARGET_SEMANTICS_SCRIPT
                assert return_by_value is True

        worker = BrowserWorker()
        replacements = iter([Element(None), Element(semantics)])

        async def resolve(_target_id: str) -> Element:
            return next(replacements)

        worker._resolve_target = resolve  # type: ignore[method-assign]
        element, current = run(worker._inspect_target('input#dynamic-radio'))  # pyright: ignore[reportPrivateUsage]
        self.assertEqual(current, semantics)
        self.assertIsNotNone(element)

    def test_custom_upload_and_associated_radio_labels(self) -> None:
        chrome = Path(os.environ.get('JOBAPPLYER_TEST_CHROME', r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
        if not chrome.is_file():
            self.fail('Required Chrome is missing; set JOBAPPLYER_TEST_CHROME to the provisioned executable')
        server = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with tempfile.TemporaryDirectory(prefix='jobapplyer-custom-controls-') as temporary:
            process = subprocess.Popen(
                [sys.executable, '-I', '-B', str(Path(__file__).with_name('worker.py'))],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', bufsize=1,
            )
            try:
                self.assertTrue(self._call(process, 'start', {'profileDir': temporary, 'browserPath': str(chrome), 'headless': True})['ok'])
                page = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/custom'})['result']
                resume = next(el for el in page['elements'] if el['type'] == 'file')
                self.assertFalse(resume['visible'])
                uploaded = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'custom-upload', 'revision': page['revision'], 'targetId': resume['id'], 'operation': 'upload', 'value': str(Path(__file__).resolve())})
                self.assertTrue(uploaded['ok'], uploaded)
                page = uploaded['result']['observation']
                self.assertEqual(next(el for el in page['elements'] if el['type'] == 'file')['files'], ['test_worker.py'])
                radio = next(el for el in page['elements'] if el['name'] == 'pronouns')
                self.assertEqual(radio['question'], 'Preferred Pronouns')
                self.assertTrue(radio['visible'])
                self.assertTrue(radio['labelTarget'])
                self.assertEqual(next(el for el in page['elements'] if el['name'] == 'authorized')['question'], 'Authorized to work?')
                checked = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'custom-check', 'revision': page['revision'], 'targetId': radio['id'], 'operation': 'check', 'value': True})
                self.assertTrue(checked['ok'], checked)
                self.assertTrue(next(el for el in checked['result']['observation']['elements'] if el['name'] == 'pronouns')['checked'])
                page = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/custom-covered'})['result']
                radio = next(el for el in page['elements'] if el['name'] == 'pronouns')
                blocked = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'covered-radio', 'revision': page['revision'], 'targetId': radio['id'], 'operation': 'check', 'value': True})
                self.assertEqual(blocked['error']['code'], 'occluded_target')
                hidden = next(el for el in page['elements'] if el['id'] == 'input#unlabelled')
                blocked = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'hidden-radio', 'revision': page['revision'], 'targetId': hidden['id'], 'operation': 'check', 'value': True})
                self.assertEqual(blocked['error']['code'], 'blocked_target')
            finally:
                if process.poll() is None:
                    self._call(process, 'close', {})
                    process.terminate()
                process.communicate(timeout=10)
                server.shutdown()
                server.server_close()

    def test_local_page_observation_and_humanized_actions(self) -> None:
        chrome = Path(os.environ.get('JOBAPPLYER_TEST_CHROME', r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
        if not chrome.is_file():
            self.fail('Required Chrome is missing; set JOBAPPLYER_TEST_CHROME to the provisioned executable')
        server = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
        Fixture.frame_origin = f'http://localhost:{server.server_port}'
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        with tempfile.TemporaryDirectory(prefix='jobapplyer-pydoll-test-') as temporary:
            process = subprocess.Popen(
                [sys.executable, '-I', '-B', str(Path(__file__).with_name('worker.py'))],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', bufsize=1,
            )
            try:
                self.assertTrue(self._call(process, 'start', {'profileDir': temporary, 'browserPath': str(chrome), 'headless': True})['ok'])
                self.assertEqual(self._call(process, 'show', {'visible': True})['error']['code'], 'headless_manual_unavailable')
                navigation = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/'})
                self.assertTrue(navigation['ok'], navigation)
                observed = navigation['result']
                self.assertEqual(observed['title'], 'Worker fixture')
                self.assertIn('Café résumé', observed['pageText'])
                answer = next(element for element in observed['elements'] if element['name'] == 'answer')
                self.assertEqual(answer['label'], 'Answer')
                self.assertGreater(answer['rect']['width'], 0)
                self.assertIsNone(next(element for element in observed['elements'] if element['name'] == 'verification_code')['value'])
                self.assertTrue(observed['completeness']['nestedFrames'])
                self.assertTrue(any(element['label'] == 'Shadow' for element in observed['elements']))
                self.assertTrue(any(element['label'] == 'Inside frame' for element in observed['elements']))
                typed = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'type-1', 'revision': observed['revision'], 'targetId': answer['id'], 'operation': 'type', 'value': 'Hello'})
                self.assertTrue(typed['ok'], typed)
                observed = typed['result']['observation']
                self.assertEqual(next(e for e in observed['elements'] if e['name'] == 'answer')['value'], 'Hello')
                button = next(element for element in observed['elements'] if element['label'] == 'Next')
                clicked = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'click-1', 'revision': observed['revision'], 'targetId': button['id'], 'operation': 'click'})
                self.assertTrue(clicked['ok'], clicked)
                self.assertIn('Done', clicked['result']['observation']['text'])
                duplicate = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'click-1', 'revision': clicked['result']['observation']['revision'], 'targetId': button['id'], 'operation': 'click'})
                self.assertEqual(duplicate['error']['code'], 'duplicate_action')
                observed = clicked['result']['observation']
                shadow = next(element for element in observed['elements'] if element['label'] == 'Shadow')
                shadow_result = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'shadow-1', 'revision': observed['revision'], 'targetId': shadow['id'], 'operation': 'click'})
                self.assertTrue(shadow_result['ok'], shadow_result)
                observed = shadow_result['result']['observation']
                frame_field = next(element for element in observed['elements'] if element['label'] == 'Inside frame')
                frame_result = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'frame-1', 'revision': observed['revision'], 'targetId': frame_field['id'], 'operation': 'type', 'value': 'Frame text'})
                self.assertTrue(frame_result['ok'], frame_result)
                observed = frame_result['result']['observation']
                choice = next(element for element in observed['elements'] if element['label'] == 'Choice')
                selected = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'select-1', 'revision': observed['revision'], 'targetId': choice['id'], 'operation': 'select', 'value': 'b'})
                self.assertTrue(selected['ok'], selected)
                keyboard = self._call(process, 'key', {'jobId': 'fixture-job', 'actionId': 'key-tab-1', 'revision': selected['result']['observation']['revision'], 'key': 'Tab'})
                self.assertTrue(keyboard['ok'], keyboard)
                observed = keyboard['result']['observation']
                opened = self._call(process, 'open_tab', {'url': f'http://127.0.0.1:{server.server_port}/popup'})
                self.assertTrue(opened['ok'], opened)
                tabs = self._call(process, 'tabs', {})['result']
                popup_tab = next((tab for tab in tabs if '/popup' in tab['url']), None)
                self.assertIsNotNone(popup_tab, tabs)
                popup_tab = cast(dict[str, Any], popup_tab)
                switched = self._call(process, 'switch_tab', {'tabId': popup_tab['id']})
                self.assertEqual(switched['result']['title'], 'Popup fixture')
                main_tab = next(tab for tab in tabs if tab['url'].endswith('/') and tab['id'] != popup_tab['id'])
                switched_back = self._call(process, 'switch_tab', {'tabId': main_tab['id']})
                self.assertEqual(switched_back['result']['title'], 'Worker fixture')
                second = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/second'})
                self.assertEqual(second['result']['title'], 'Second fixture')
                history = self._call(process, 'history', {'direction': 'back'})
                self.assertEqual(history['result']['title'], 'Worker fixture')
                scroll_page = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/scroll'})['result']
                self.assertEqual(scroll_page['viewport']['scrollY'], 0)
                self.assertEqual(scroll_page['scrollBounds'], {'canUp': False, 'canDown': True})
                scrolled_down = self._call(process, 'scroll', {'direction': 'down', 'distance': 600})
                self.assertTrue(scrolled_down['ok'], scrolled_down)
                self.assertGreater(scrolled_down['result']['viewport']['scrollY'], 0)
                self.assertTrue(scrolled_down['result']['scrollBounds']['canUp'])
                scrolled_up = self._call(process, 'scroll', {'direction': 'up', 'distance': 600})
                self.assertTrue(scrolled_up['ok'], scrolled_up)
                self.assertLess(scrolled_up['result']['viewport']['scrollY'], scrolled_down['result']['viewport']['scrollY'])
                covered = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/covered'})
                frame_field = next(element for element in covered['result']['elements'] if element['label'] == 'Inside frame')
                blocked = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'covered-1', 'revision': covered['result']['revision'], 'targetId': frame_field['id'], 'operation': 'click'})
                self.assertEqual(blocked['error']['code'], 'occluded_target')
                stale = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/stale'})['result']
                stale_button = next(element for element in stale['elements'] if element['label'] == 'Original')
                time.sleep(1.2)
                stale_result = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'stale-1', 'revision': stale['revision'], 'targetId': stale_button['id'], 'operation': 'click'})
                self.assertEqual(stale_result['error']['code'], 'stale_target')
                popup_page = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/'})['result']
                popup_button = next(element for element in popup_page['elements'] if element['label'] == 'Open popup')
                popup_click = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'popup-click-1', 'revision': popup_page['revision'], 'targetId': popup_button['id'], 'operation': 'click'}, timeout_ms=3000)
                if popup_click['ok']:
                    self.assertTrue(any('/popup' in tab['url'] for tab in popup_click['result']['observation']['tabs']))
                else:
                    self.assertEqual(popup_click['error']['code'], 'timeout')
                    after_timeout = self._call(process, 'snapshot', {})
                    self.assertEqual(after_timeout['error']['code'], 'not_started')
                self._call(process, 'close', {})
                process.terminate()
                process.communicate(timeout=10)
                process = subprocess.Popen(
                    [sys.executable, '-I', '-B', str(Path(__file__).with_name('worker.py'))],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    text=True, encoding='utf-8', bufsize=1,
                )
                self.assertTrue(self._call(process, 'start', {'profileDir': temporary, 'browserPath': str(chrome), 'headless': True})['ok'])
                restarted_page = self._call(process, 'navigate', {'url': f'http://127.0.0.1:{server.server_port}/'})
                self.assertTrue(restarted_page['ok'], restarted_page)
                observed = restarted_page['result']
                answer = next(element for element in observed['elements'] if element['name'] == 'answer')
                duplicate_after_restart = self._call(process, 'act', {'jobId': 'fixture-job', 'actionId': 'type-1', 'revision': observed['revision'], 'targetId': answer['id'], 'operation': 'type', 'value': 'again'})
                self.assertEqual(duplicate_after_restart['error']['code'], 'duplicate_action')
            finally:
                if process.poll() is None:
                    self._call(process, 'close', {})
                process.terminate()
                process.communicate(timeout=10)
                server.shutdown()
                server.server_close()

    def _call(self, process: subprocess.Popen[str], command: str, payload: dict[str, Any], timeout_ms: int = 15000) -> dict[str, Any]:
        assert process.stdin is not None and process.stdout is not None
        request_id = str(uuid.uuid4())
        process.stdin.write(json.dumps({'version': VERSION, 'id': request_id, 'command': command, 'payload': payload, 'timeoutMs': timeout_ms}) + '\n')
        process.stdin.flush()
        result = json.loads(process.stdout.readline())
        return cast(dict[str, Any], result)


if __name__ == '__main__':
    unittest.main()
