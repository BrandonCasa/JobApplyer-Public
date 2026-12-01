"""Persistent versioned JSON-lines PyDoll worker.

Only the main process should launch this module. Browser pages cannot address the
worker. Every action is tied to an observed target and revision.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import socket
import sqlite3
import sys
from io import TextIOWrapper
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlparse

# Isolated Python (-I) omits the script directory from sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from action_ledger import Binding, claim, complete, lookup
from jsonschema import ValidationError
from observation import (
    FRAME_ELEMENT_SCRIPT,
    INTERACTIVE_SELECTOR,
    OBSERVE_SCRIPT,
    TARGET_SEMANTICS_SCRIPT,
)
from protocol import VERSION, validate_observation, validate_request, validate_result
from pydoll.browser.chromium import Chrome
from pydoll.browser.options import ChromiumOptions
from pydoll.browser.tab import Tab
from pydoll.commands.page_commands import PageCommands
from pydoll.constants import Key, ScrollPosition
from pydoll.exceptions import BrowserNotRunning, InvalidIFrame
from pydoll.protocol.browser.types import WindowState
from pydoll.protocol.fingerprint.types import FingerprintConfig
from pydoll.protocol.target.types import TargetInfo


def available_loopback_port() -> int:
    """Reserve an OS-selected CDP port instead of PyDoll's small random range."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(('127.0.0.1', 0))
        return cast(int, listener.getsockname()[1])


class StartupChrome(Chrome):
    """Wait for initial page publication after the CDP endpoint becomes ready."""

    _waiting_for_initial_page = False

    async def start(self, headless: bool = False) -> Tab:
        self._waiting_for_initial_page = True
        try:
            return await super().start(headless=headless)
        finally:
            self._waiting_for_initial_page = False

    async def get_targets(self) -> list[TargetInfo]:
        # Chrome can answer browser commands before publishing a page target.
        # Only retry this read during startup; never restart the browser or replay
        # navigation/input, and retain PyDoll's normal startup and failure cleanup.
        deadline = asyncio.get_running_loop().time() + 5
        while True:
            targets = await super().get_targets()
            if not self._waiting_for_initial_page or any(
                target.get('type') == 'page'
                and 'extension' not in target.get('url', '')
                and target.get('targetId')
                for target in targets
            ):
                return targets
            if asyncio.get_running_loop().time() >= deadline:
                return targets
            await asyncio.sleep(0.1)


class WorkerError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class BrowserWorker:
    def __init__(self) -> None:
        self.browser: Chrome | None = None
        self.tab: Any = None
        self.revision = 0
        self.targets: dict[str, dict[str, Any]] = {}
        self.ledger: sqlite3.Connection | None = None
        self.fingerprint: FingerprintConfig = {'navigator': {'platform': 'Win32'}}
        self.fingerprinted_tabs: set[str] = set()
        self.headless = False
        self.session_name = 'application'

    async def hello(self) -> dict[str, object]:
        return {'protocolVersion': VERSION, 'ledgerVersion': 2}

    async def start(self, payload: dict[str, Any]) -> dict[str, Any]:
        if self.browser is not None:
            raise WorkerError('already_started', 'Browser is already running')
        self.session_name = payload.get('session', 'application')
        profile_dir = payload.get('profileDir')
        browser_path = payload.get('browserPath')
        if not isinstance(profile_dir, str) or not Path(profile_dir).is_absolute():
            raise WorkerError('invalid_profile', 'An absolute profileDir is required')
        if browser_path is not None and (not isinstance(browser_path, str) or not Path(browser_path).is_file()):
            raise WorkerError('invalid_browser', 'browserPath must name an existing browser')
        profile = Path(profile_dir)
        profile.mkdir(parents=True, exist_ok=True)
        if (profile.parent.parent / 'restore-in-progress.json').exists():
            raise WorkerError('restore_in_progress', 'Data restoration must complete before browser startup')
        self.ledger = sqlite3.connect(profile / 'action-ledger.sqlite')
        self.ledger.execute('PRAGMA locking_mode=EXCLUSIVE')
        self.ledger.execute('PRAGMA synchronous=FULL')
        self.ledger.execute('CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, created_at REAL NOT NULL, state TEXT NOT NULL)')
        self.ledger.commit()
        options = ChromiumOptions()
        options.add_argument(f'--user-data-dir={profile_dir}')
        self.headless = payload.get('headless') is True
        options.headless = self.headless
        if self.headless:
            options.add_argument('--window-size=1920,1080')
            self.fingerprint['screen'] = {
                'width': 1920,
                'height': 1080,
                'avail_width': 1920,
                'avail_height': 1040,
                'outer_width': 1920,
                'outer_height': 1080,
                'device_pixel_ratio': 1.0,
            }
        if browser_path:
            options.binary_location = browser_path
        options.block_notifications = True
        options.password_manager_enabled = False
        self.browser = StartupChrome(options=options, connection_port=available_loopback_port())
        try:
            self.tab = await self.browser.start()
            # Apply a coherent, minimal profile before navigation. Unspecified
            # signals retain the real browser and host characteristics.
            timezone = payload.get('timezone')
            if isinstance(timezone, str) and timezone:
                self.fingerprint['timezone'] = timezone
            await self._fingerprint_tab(self.tab)
            return {'started': True, 'humanized': True}
        except BaseException:
            await self.close()
            raise

    async def navigate_effect(self, payload: dict[str, object]) -> dict[str, object]:
        self._require_tab()
        if payload['revision'] != self.revision:
            raise WorkerError('stale_observation', 'Observe before effect navigation')
        url = payload['url']
        action_id = payload['actionId']
        if not isinstance(url, str) or not isinstance(action_id, str):
            raise WorkerError('invalid_payload', 'Expected URL and action ID')
        if urlparse(url).scheme not in {'http', 'https'}:
            raise WorkerError('invalid_url', 'Only HTTP and HTTPS URLs are allowed')
        self._reserve_action_id(action_id, {**payload, 'operation': 'navigate'})
        await self.tab.go_to(url, timeout=60)
        observed = await self.snapshot()
        assert self.ledger is not None
        complete(self.ledger, action_id)
        return {'actionId': payload['actionId'], 'observation': observed}

    async def navigate(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        url = payload.get('url')
        if not isinstance(url, str) or urlparse(url).scheme not in {'http', 'https'}:
            raise WorkerError('invalid_url', 'Only HTTP and HTTPS URLs are allowed')
        await self.tab.go_to(url, timeout=60)
        return await self.snapshot()

    async def snapshot(self) -> dict[str, Any]:
        self._require_tab()
        raw: Any = None
        # CDP can briefly expose a stale frame context immediately after
        # navigation, even on a top-level page with no iframes. Retry the
        # observation itself; no browser input is dispatched here.
        for attempt in range(3):
            try:
                raw = await self.tab.execute_script(OBSERVE_SCRIPT, return_by_value=True)
                break
            except InvalidIFrame:
                if attempt == 2:
                    raise
                await asyncio.sleep(0.15 * (attempt + 1))
        response = cast(dict[str, Any], raw)
        observation = response.get('result', {}).get('result', {}).get('value')
        if not isinstance(observation, dict):
            raise WorkerError('observation_failed', 'The page observation did not return an object')
        observation = cast(dict[str, Any], observation)
        self.revision += 1
        entries = cast(list[dict[str, Any]], observation.get('elements', []))
        frames = cast(list[dict[str, Any]], observation.get('frames', []))
        for frame in frames:
            if frame.get('accessible') is True or not isinstance(frame.get('id'), str):
                continue
            try:
                iframe = await self._resolve_target(frame['id'])
                if iframe is None:
                    continue
                children_raw: Any = await iframe.query(INTERACTIVE_SELECTOR, find_all=True, raise_exc=False)
                children = cast(list[Any], children_raw) if isinstance(children_raw, list) else ([children_raw] if children_raw is not None else [])
                frame_rect = cast(dict[str, float], frame.get('rect') or {})
                for child in children:
                    raw_child: Any = await child.execute_script(FRAME_ELEMENT_SCRIPT, return_by_value=True)
                    child_data_raw: Any = raw_child.get('result', {}).get('result', {}).get('value')
                    if not isinstance(child_data_raw, dict):
                        continue
                    child_data = cast(dict[str, Any], child_data_raw)
                    if not isinstance(child_data.get('id'), str):
                        continue
                    local_rect = cast(dict[str, float], child_data['rect'])
                    rect = {**local_rect, 'x': local_rect['x'] + frame_rect['x'], 'y': local_rect['y'] + frame_rect['y']}
                    child_data['id'] = frame['id'] + '::' + child_data['id']
                    child_data['frameId'] = frame['id']
                    child_data['rect'] = rect
                    viewport = cast(dict[str, float], observation['viewport'])
                    child_data['documentRect'] = {**rect, 'x': rect['x'] + viewport['scrollX'], 'y': rect['y'] + viewport['scrollY']}
                    child_data['inViewport'] = rect['x'] >= 0 and rect['y'] >= 0 and rect['x'] < viewport['width'] and rect['y'] < viewport['height']
                    child_data['occluded'] = False
                    entries.append(child_data)
                frame['accessible'] = True
            except (AttributeError, InvalidIFrame, KeyError, TypeError, ValueError):
                continue
        observation['completeness']['nestedFrames'] = all(frame.get('accessible') is True for frame in frames)
        observation['tabs'] = await self.tabs()
        validate_observation(observation)
        self.targets = {entry['id']: entry for entry in entries if isinstance(entry.get('id'), str)}
        stable = json.dumps(observation, sort_keys=True)
        observation['revision'] = self.revision
        observation['text'] = observation.get('pageText', '')
        observation['blocked'] = False
        observation['fingerprint'] = hashlib.sha256(stable.encode()).hexdigest()
        observation['tabs'] = await self.tabs()
        return observation

    async def act(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        action_id = payload.get('actionId')
        if not isinstance(action_id, str) or not action_id:
            raise WorkerError('invalid_action', 'actionId is required')
        if self.ledger is None:
            raise WorkerError('not_started', 'Action ledger is unavailable')
        if self.ledger.execute('SELECT 1 FROM actions WHERE id = ?', (action_id,)).fetchone():
            raise WorkerError('duplicate_action', 'Action ID was already dispatched')
        if payload.get('revision') != self.revision:
            raise WorkerError('stale_observation', 'Observe the page again before acting')
        target_id = payload.get('targetId')
        target = self.targets.get(target_id) if isinstance(target_id, str) else None
        if target is None or not isinstance(target_id, str):
            raise WorkerError('unknown_target', 'Target was not in the current observation')
        operation = payload.get('operation')
        if operation not in {'click', 'double_click', 'hover', 'type', 'clear', 'check', 'select', 'upload', 'focus', 'drag', 'navigate'}:
            raise WorkerError('unsupported_action', 'Unsupported target action')
        native_upload = operation == 'upload' and target.get('type') == 'file'
        label_target = target.get('labelTarget') if operation in {'check', 'click'} and target.get('type') in {'radio', 'checkbox'} else None
        element, current = await self._inspect_target(target_id)
        if (not native_upload and not label_target and not await element.is_visible()) or not element.is_enabled:
            raise WorkerError('blocked_target', 'Target is hidden or disabled')
        semantic_keys = ('tag', 'role', 'type', 'label', 'name', 'href', 'question',
                         'value', 'checked', 'required', 'disabled', 'options', 'labelTarget')
        if any(current.get(key) != target.get(key) for key in semantic_keys):
            raise WorkerError('stale_target', 'Target meaning or value changed since observation')
        click_element, click_id = element, target_id
        if isinstance(label_target, str):
            # Resolve only the associated label recorded in this observation, in
            # the input's own frame/shadow root. Never use a model-provided target.
            parts = re.split(r'(>>>|::)', target_id)
            click_id = ''.join(parts[:-1]) + label_target
            click_element = await self._resolve_target(click_id)
            if click_element is None or not await click_element.is_visible():
                raise WorkerError('blocked_target', 'Associated label is hidden or missing')
        # Record before dispatch. If a call fails after browser input, callers
        # must reconcile; the same action ID cannot be used again.
        self._reserve_action_id(action_id, payload)
        value = payload.get('value')
        if operation == 'navigate':
            href = target.get('href')
            if target.get('tag') != 'a' or not isinstance(href, str) or urlparse(href).scheme not in {'http', 'https'}:
                raise WorkerError('invalid_target', 'Navigation requires an observed HTTP link')
            await self.tab.go_to(href, timeout=60)
        elif operation == 'click':
            if not await self._is_uncovered(click_element, click_id, target):
                raise WorkerError('occluded_target', 'Target is covered')
            await click_element.click(humanize=True)
        elif operation == 'double_click':
            if not await self._is_uncovered(element, target_id, target):
                raise WorkerError('occluded_target', 'Target is covered')
            await element.click(humanize=True)
            await element.click(humanize=True)
        elif operation == 'hover':
            bounds = await element.get_bounds_using_js()
            await self.tab.mouse.move(bounds['x'] + bounds['width'] / 2, bounds['y'] + bounds['height'] / 2, humanize=True)
        elif operation == 'focus':
            await element.focus()
        elif operation == 'clear':
            await element.clear()
        elif operation == 'type':
            if not isinstance(value, str):
                raise WorkerError('invalid_value', 'Text value is required')
            await element.clear()
            exact = target.get('type') == 'password' or payload.get('exact') is True
            await element.type_text(value, humanize=not exact)
            observed_raw = await element.execute_script('return this.isContentEditable ? this.textContent : this.value', return_by_value=True)
            observed = observed_raw.get('result', {}).get('result', {}).get('value')
            if observed != value:
                raise WorkerError('value_mismatch', 'Typed value did not match the requested text')
        elif operation == 'check':
            if not isinstance(value, bool):
                raise WorkerError('invalid_value', 'Boolean value is required')
            if target.get('checked') != value:
                if not await self._is_uncovered(click_element, click_id, target):
                    raise WorkerError('occluded_target', 'Target is covered')
                await click_element.click(humanize=True)
                checked_raw = await element.execute_script('return this.checked', return_by_value=True)
                if checked_raw.get('result', {}).get('result', {}).get('value') is not value:
                    raise WorkerError('value_mismatch', 'Checked state did not match the requested value')
        elif operation == 'select':
            if not isinstance(value, str):
                raise WorkerError('invalid_value', 'Option value is required')
            options = cast(list[dict[str, Any]], target.get('options') or [])
            if value not in {opt.get('value') for opt in options}:
                raise WorkerError('invalid_option', 'Option was not observed')
            if target.get('tag') != 'select':
                raise WorkerError('invalid_target', 'Select requires a native select element')
            index = next((i for i, opt in enumerate(options) if opt.get('value') == value), None)
            if index is None:
                raise WorkerError('invalid_option', 'Option was not observed')
            await element.focus()
            await self.tab.keyboard.press(Key.HOME)
            for _ in range(index):
                await self.tab.keyboard.press(Key.ARROWDOWN)
            await self.tab.keyboard.press(Key.ENTER)
            observed_raw = await element.execute_script('return this.value', return_by_value=True)
            if observed_raw.get('result', {}).get('result', {}).get('value') != value:
                raise WorkerError('value_mismatch', 'Selected option did not match the requested value')
        elif operation == 'upload':
            if target.get('type') != 'file' or not isinstance(value, str) or not Path(value).is_file():
                raise WorkerError('invalid_upload', 'Authorized file input and existing path required')
            await element.set_input_files(Path(value))
        elif operation == 'drag':
            destination_id = payload.get('destinationId')
            if not isinstance(destination_id, str) or destination_id not in self.targets:
                raise WorkerError('unknown_target', 'Drag destination was not observed')
            destination = await self._resolve_target(destination_id)
            if destination is None or not await destination.is_visible():
                raise WorkerError('stale_target', 'Drag destination no longer exists')
            if not await self._is_uncovered(element, target_id, target):
                raise WorkerError('occluded_target', 'Drag source is covered')
            destination_target = self.targets[destination_id]
            if not await self._is_uncovered(destination, destination_id, destination_target):
                raise WorkerError('occluded_target', 'Drag destination is covered')
            start = await element.get_bounds_using_js()
            end = await destination.get_bounds_using_js()
            try:
                await self.tab.mouse.drag(start['x'] + start['width']/2, start['y'] + start['height']/2,
                                          end['x'] + end['width']/2, end['y'] + end['height']/2, humanize=True)
            finally:
                # Cancellation can arrive after the mouse press and before release.
                await asyncio.shield(self.tab.mouse.up())
        observed = await self.snapshot()
        complete(self.ledger, action_id)
        return {'actionId': action_id, 'observation': observed}

    async def key(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        action_id = payload.get('actionId')
        if not isinstance(action_id, str) or not action_id:
            raise WorkerError('invalid_action', 'actionId is required')
        if payload.get('revision') != self.revision:
            raise WorkerError('stale_observation', 'Observe the page again before acting')
        keys = {
            'Tab': Key.TAB, 'Enter': Key.ENTER, 'Escape': Key.ESCAPE,
            'ArrowUp': Key.ARROWUP, 'ArrowDown': Key.ARROWDOWN,
            'ArrowLeft': Key.ARROWLEFT, 'ArrowRight': Key.ARROWRIGHT,
            'Home': Key.HOME, 'End': Key.END,
            'PageUp': Key.PAGEUP, 'PageDown': Key.PAGEDOWN,
        }
        key_name = payload.get('key')
        if not isinstance(key_name, str) or key_name not in keys:
            raise WorkerError('invalid_key', 'Key is outside the permitted navigation set')
        if key_name == 'Enter':
            target_id = payload.get('targetId')
            target = self.targets.get(target_id) if isinstance(target_id, str) else None
            if target is None or not isinstance(target_id, str) or target.get('role') not in {'option', 'menuitem'}:
                raise WorkerError('invalid_key_target', 'Enter requires an observed focused menu choice')
            element, current = await self._inspect_target(target_id)
            if any(current.get(key) != target.get(key) for key in ('tag', 'role', 'type', 'label', 'name', 'value', 'disabled')):
                raise WorkerError('stale_target', 'Keyboard target meaning changed')
            focused = await element.execute_script('return this.getRootNode().activeElement === this', return_by_value=True)
            if focused.get('result', {}).get('result', {}).get('value') is not True:
                raise WorkerError('stale_target', 'Keyboard focus changed before dispatch')
        self._reserve_action_id(action_id, payload)
        await self.tab.keyboard.press(keys[key_name])
        observed = await self.snapshot()
        assert self.ledger is not None
        complete(self.ledger, action_id)
        return {'actionId': action_id, 'observation': observed}

    async def reconcile(self, payload: dict[str, object]) -> dict[str, object]:
        if self.ledger is None:
            raise WorkerError('not_started', 'Action ledger is unavailable')
        action_id = payload['actionId']
        if not isinstance(action_id, str):
            raise WorkerError('invalid_payload', 'Expected action ID')
        return lookup(self.ledger, action_id)

    def _reserve_action_id(self, action_id: str, payload: dict[str, object]) -> None:
        if self.ledger is None:
            raise WorkerError('not_started', 'Action ledger is unavailable')
        binding = Binding.model_validate({'jobId': payload['jobId'], 'session': self.session_name,
                          'revision': payload['revision'], 'targetId': payload.get('targetId', ''),
                          'operation': payload.get('operation', 'key:' + str(payload.get('key', '')))})
        try:
            claim(self.ledger, action_id, binding)
        except sqlite3.IntegrityError as error:
            raise WorkerError('duplicate_action', 'Action ID was already dispatched') from error

    async def scroll(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        direction = payload.get('direction')
        distance = payload.get('distance')
        positions = {'up': ScrollPosition.UP, 'down': ScrollPosition.DOWN,
                     'left': ScrollPosition.LEFT, 'right': ScrollPosition.RIGHT}
        if direction not in positions or not isinstance(distance, (int, float)) or not 1 <= distance <= 5000:
            raise WorkerError('invalid_scroll', 'Direction and a distance from 1 to 5000 are required')
        await self.tab.scroll.by(positions[direction], distance, humanize=True)
        return await self.snapshot()

    async def screenshot(self) -> dict[str, Any]:
        self._require_tab()
        return {'base64': await self.tab.take_screenshot(as_base64=True)}

    async def tabs(self) -> list[dict[str, Any]]:
        self._require_tab()
        assert self.browser is not None
        # Target metadata is atomic at the browser endpoint. Evaluating every tab
        # races Chrome's session-restoration cleanup and can inspect a closed page.
        targets = await self.browser.get_targets()
        return [{'id': target['targetId'], 'url': target['url'], 'title': target['title'],
                 'active': target['targetId'] == getattr(self.tab, '_target_id', None)}
                for target in targets if target['type'] == 'page']

    async def switch_tab(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        assert self.browser is not None
        tab_id = payload.get('tabId')
        if not isinstance(tab_id, str):
            raise WorkerError('invalid_tab', 'tabId is required')
        for tab in await self.browser.get_opened_tabs():
            if getattr(tab, '_target_id', None) == tab_id:
                await self._fingerprint_tab(tab)
                self.tab = tab
                await tab.bring_to_front()
                return await self.snapshot()
        raise WorkerError('unknown_tab', 'Tab is no longer open')

    async def open_tab(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        assert self.browser is not None
        url = payload.get('url')
        if not isinstance(url, str) or urlparse(url).scheme not in {'http', 'https'}:
            raise WorkerError('invalid_url', 'Only HTTP and HTTPS URLs are allowed')
        tab = await self.browser.new_tab()
        await self._fingerprint_tab(tab)
        await tab.go_to(url, timeout=60)
        self.tab = tab
        return await self.snapshot()

    async def history(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        direction = payload.get('direction')
        if direction not in {'back', 'forward'}:
            raise WorkerError('invalid_history', 'Direction must be back or forward')
        raw = await self.tab._execute_command(PageCommands.get_navigation_history())
        history = raw['result']
        index = history['currentIndex'] + (-1 if direction == 'back' else 1)
        entries = history['entries']
        if index < 0 or index >= len(entries):
            raise WorkerError('no_history', 'No history entry in that direction')
        destination = entries[index]['url']
        await self.tab._execute_command(PageCommands.navigate_to_history_entry(entries[index]['id']))
        for _ in range(40):
            if await self.tab.current_url == destination:
                break
            await asyncio.sleep(0.05)
        return await self.snapshot()

    async def show(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require_tab()
        if self.headless:
            raise WorkerError('headless_manual_unavailable', 'Manual browser takeover is unavailable in headless mode')
        assert self.browser is not None
        if payload.get('visible') is True:
            await self.browser.set_window_bounds({'windowState': WindowState.NORMAL})
            await self.tab.bring_to_front()
            return {'visible': True}
        if payload.get('visible') is False:
            await self.browser.set_window_minimized()
            return {'visible': False}
        raise WorkerError('invalid_visibility', 'visible must be boolean')

    async def close(self) -> dict[str, Any]:
        browser = self.browser
        self.browser = None
        self.tab = None
        self.targets.clear()
        try:
            if browser is not None:
                await browser.stop()
        except BrowserNotRunning:
            # Failed startup has no live browser; preserve its original error.
            pass
        finally:
            if self.ledger is not None:
                self.ledger.close()
                self.ledger = None
            self.fingerprinted_tabs.clear()
        return {'closed': True}

    def _require_tab(self) -> None:
        if self.tab is None:
            raise WorkerError('not_started', 'Start the browser before this command')

    async def _fingerprint_tab(self, tab: Any) -> None:
        tab_id = getattr(tab, '_target_id', None)
        if isinstance(tab_id, str) and tab_id not in self.fingerprinted_tabs:
            await tab.apply_fingerprint(self.fingerprint)
            self.fingerprinted_tabs.add(tab_id)

    async def _resolve_target(self, target_id: str) -> Any:
        parts = re.split(r'(>>>|::)', target_id)
        if not parts or not parts[0]:
            return None
        element = await self.tab.query(parts[0], raise_exc=False)
        for index in range(1, len(parts), 2):
            if element is None or index + 1 >= len(parts):
                return None
            if parts[index] == '>>>':
                root = await element.get_shadow_root()
                element = await root.query(parts[index + 1], raise_exc=False)
            else:
                element = await element.query(parts[index + 1], raise_exc=False)
        return element

    async def _inspect_target(self, target_id: str) -> tuple[Any, dict[str, Any]]:
        """Resolve and inspect one observed selector without accepting a replacement blindly.

        React forms can detach a node between the selector lookup and CDP script
        evaluation. Re-resolving the same snapshot-local selector is safe because
        ``act`` still compares every action-relevant semantic before dispatch.
        """
        found = False
        for attempt in range(3):
            element = await self._resolve_target(target_id)
            if element is not None:
                found = True
                current_raw = await element.execute_script(
                    TARGET_SEMANTICS_SCRIPT, return_by_value=True
                )
                current = current_raw.get('result', {}).get('result', {}).get('value')
                if isinstance(current, dict):
                    return element, cast(dict[str, Any], current)
            if attempt < 2:
                await asyncio.sleep(0.05 * (attempt + 1))
        if not found:
            raise WorkerError('stale_target', 'Observed target no longer exists')
        raise WorkerError('stale_target', 'Target can no longer be inspected')

    async def _is_uncovered(self, element: Any, target_id: str, target: dict[str, Any]) -> bool:
        if '::' in target_id:
            outer_frame = await self._resolve_target(target_id.split('::', 1)[0])
            if outer_frame is None:
                return False
            rect = cast(dict[str, float], target.get('rect') or {})
            x = rect.get('x', -1) + rect.get('width', 0) / 2
            y = rect.get('y', -1) + rect.get('height', 0) / 2
            parent_hit = await outer_frame.execute_script(
                f'const hit = document.elementFromPoint({x}, {y}); return hit === this || this.contains(hit)',
                return_by_value=True,
            )
            if parent_hit.get('result', {}).get('result', {}).get('value') is not True:
                return False
        if '>>>' not in target_id:
            return bool(await element.is_on_top())
        result = await element.execute_script('''
            const rect = this.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2);
            let node = this;
            while (node) {
              if (hit === node || node.contains(hit)) return true;
              node = node.getRootNode()?.host || null;
            }
            return false;
        ''', return_by_value=True)
        return result.get('result', {}).get('result', {}).get('value') is True


async def serve() -> None:
    # Windows pipe streams inherit the console code page unless configured.
    cast(TextIOWrapper, sys.stdin).reconfigure(encoding='utf-8')
    cast(TextIOWrapper, sys.stdout).reconfigure(encoding='utf-8')
    worker = BrowserWorker()
    pending: dict[str, asyncio.Task[None]] = {}
    seen: set[str] = set()
    write_lock = asyncio.Lock()
    browser_lock = asyncio.Lock()

    async def emit(message: dict[str, Any]) -> None:
        async with write_lock:
            sys.stdout.write(json.dumps(message, separators=(',', ':'), ensure_ascii=False) + '\n')
            sys.stdout.flush()

    async def dispatch(request: dict[str, Any]) -> None:
        request_id = request['id']
        command = 'unknown'
        try:
            command = request['command']
            payload_raw: Any = request.get('payload') or {}
            if not isinstance(payload_raw, dict):
                raise WorkerError('invalid_payload', 'payload must be an object')
            payload = cast(dict[str, Any], payload_raw)
            handler = getattr(worker, command, None)
            if command not in {'hello', 'reconcile', 'start', 'navigate_effect', 'navigate', 'snapshot', 'act', 'key', 'scroll', 'screenshot', 'show', 'tabs', 'switch_tab', 'open_tab', 'history', 'close'} or handler is None:
                raise WorkerError('unknown_command', 'Unknown command')
            timeout_ms = request.get('timeoutMs', 120000)
            if not isinstance(timeout_ms, int) or not 100 <= timeout_ms <= 300000:
                raise WorkerError('invalid_timeout', 'timeoutMs must be between 100 and 300000')
            async with browser_lock:
                call = handler(payload) if command in {'reconcile', 'start', 'navigate_effect', 'navigate', 'act', 'key', 'scroll', 'show', 'switch_tab', 'open_tab', 'history'} else handler()
                result = await asyncio.wait_for(call, timeout_ms / 1000)
            validate_result(command, result)
            await emit({'version': VERSION, 'id': request_id, 'ok': True, 'result': result})
        except asyncio.CancelledError:
            # PyDoll can be interrupted between key-down and key-up. Closing the
            # owned browser releases input state and prevents late page actions.
            try:
                await worker.close()
            except (OSError, RuntimeError):
                pass
            await emit({'version': VERSION, 'id': request_id, 'ok': False, 'error': {'code': 'cancelled', 'message': 'Operation cancelled; browser outcome may be uncertain'}})
        except TimeoutError:
            try:
                await worker.close()
            except (OSError, RuntimeError):
                pass
            await emit({'version': VERSION, 'id': request_id, 'ok': False, 'error': {'code': 'timeout', 'message': 'Operation timed out; browser outcome may be uncertain'}})
        except WorkerError as error:
            await emit({'version': VERSION, 'id': request_id, 'ok': False, 'error': {'code': error.code, 'message': str(error)}})
        except Exception as error:  # noqa: BLE001 - process boundary must reply, never crash silently
            await emit({'version': VERSION, 'id': request_id, 'ok': False, 'error': {'code': 'browser_error', 'message': f'{command}: {type(error).__name__}'}})
        finally:
            pending.pop(request_id, None)

    while line := await asyncio.to_thread(sys.stdin.readline):
        try:
            request = validate_request(json.loads(line))
            request_id = request['id']
            if not isinstance(request_id, str):
                raise TypeError('Invalid request ID')
            if request_id in seen:
                await emit({'version': VERSION, 'id': request_id, 'ok': False, 'error': {'code': 'duplicate_request', 'message': 'Request ID was already used'}})
                continue
            seen.add(request_id)
            if request.get('command') == 'cancel':
                cancel_payload = cast(dict[str, Any], request.get('payload') or {})
                target = cancel_payload.get('requestId')
                task = pending.get(target) if isinstance(target, str) else None
                if task is not None:
                    task.cancel()
                await emit({'version': VERSION, 'id': request_id, 'ok': True, 'result': {'cancelled': task is not None}})
            elif request_id in pending:
                await emit({'version': VERSION, 'id': request_id, 'ok': False, 'error': {'code': 'duplicate_request', 'message': 'Request ID is in use'}})
            else:
                pending[request_id] = asyncio.create_task(dispatch(request))
        except (ValueError, TypeError, KeyError, ValidationError):
            await emit({'version': VERSION, 'id': None, 'ok': False, 'error': {'code': 'invalid_request', 'message': 'Invalid protocol envelope'}})
    for task in pending.values():
        task.cancel()
    await worker.close()


if __name__ == '__main__':
    asyncio.run(serve())
