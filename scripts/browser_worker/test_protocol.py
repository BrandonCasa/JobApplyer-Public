"""Shared malformed-input fixtures and real SQLite recovery evidence."""
from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from action_ledger import Binding, claim, complete, lookup
from jsonschema import ValidationError
from protocol import object_value, validate_request, validate_result
from pydantic import TypeAdapter


class ProtocolTests(unittest.TestCase):
    def test_shared_requests(self) -> None:
        fixtures = Path(__file__).resolve().parents[2] / 'tests/fixtures/worker-contract.json'
        entries = TypeAdapter(list[dict[str, object]]).validate_json(fixtures.read_text())
        for entry in entries:
            with self.subTest(name=entry['name']):
                if entry['valid']:
                    validate_request(entry['request'])
                else:
                    with self.assertRaises((ValueError, TypeError, ValidationError)):
                        validate_request(entry['request'])

    def test_shared_results(self) -> None:
        fixtures = Path(__file__).resolve().parents[2] / 'tests/fixtures/worker-results.json'
        entries = TypeAdapter(list[dict[str, object]]).validate_json(fixtures.read_text())
        for entry in entries:
            with self.subTest(name=entry['name']):
                command = entry['command']
                self.assertIsInstance(command, str)
                if not isinstance(command, str):
                    raise TypeError('Expected fixture command')
                if entry['valid']:
                    validate_result(command, entry['result'])
                else:
                    with self.assertRaises((ValueError, TypeError, ValidationError)):
                        validate_result(command, entry['result'])

    def test_results_reject_missing_handshake_and_incomplete_observations(self) -> None:
        validate_result('hello', {'protocolVersion': 2, 'ledgerVersion': 2})
        for value in ({}, {'protocolVersion': 1, 'ledgerVersion': 2}):
            with self.assertRaises(ValidationError):
                validate_result('hello', value)
        with self.assertRaises(ValidationError):
            validate_result('snapshot', {'revision': 1, 'elements': []})

    def test_completed_request_ids_cannot_replay(self) -> None:
        request: dict[str, object] = {'version': 2, 'id': 'same-id', 'command': 'hello', 'payload': {}}
        with subprocess.Popen([sys.executable, '-I', '-B', str(Path(__file__).with_name('worker.py'))],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              text=True) as process:
            assert process.stdin is not None and process.stdout is not None
            try:
                process.stdin.write(json.dumps(request) + '\n')
                process.stdin.flush()
                first = object_value(json.loads(process.stdout.readline()))
                self.assertTrue(first['ok'])
                process.stdin.write(json.dumps(request) + '\n')
                process.stdin.flush()
                second = object_value(json.loads(process.stdout.readline()))
                self.assertEqual(object_value(second['error'])['code'], 'duplicate_request')
            finally:
                process.terminate()
                process.communicate(timeout=10)

    def test_durable_claim_and_lost_acknowledgement_survive_restart(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'actions.sqlite'
            database = sqlite3.connect(path)
            database.execute('CREATE TABLE actions (id TEXT PRIMARY KEY, created_at REAL, state TEXT)')
            binding = Binding(jobId='job', session='application', revision=4, targetId='submit', operation='click')
            self.assertEqual(lookup(database, 'action')['state'], 'absent')
            claim(database, 'action', binding)
            database.close()
            database = sqlite3.connect(path)
            self.assertEqual(lookup(database, 'action')['state'], 'claimed')
            with self.assertRaises(sqlite3.IntegrityError):
                claim(database, 'action', binding)
            database.rollback()
            complete(database, 'action')
            database.close()
            database = sqlite3.connect(path)
            evidence = lookup(database, 'action')
            self.assertEqual(evidence['state'], 'completed')
            self.assertEqual(object_value(evidence['binding'])['jobId'], 'job')
            self.assertNotIn('value', json.dumps(evidence))
            database.close()


if __name__ == '__main__':
    unittest.main()
