"""Versioned evidence in the existing ledger state column; never replay a claimed ID.

Version 1 workers only test ID existence, so they retain duplicate prevention for
these records. Legacy plain-text states remain readable but cannot prove binding.
"""
from __future__ import annotations

import json
import sqlite3
import time
from typing import Literal

from pydantic import BaseModel, ConfigDict


class Binding(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    jobId: str
    session: str
    revision: int
    targetId: str
    operation: str


class Evidence(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    format: Literal[2] = 2
    binding: Binding
    state: Literal['claimed', 'completed']


def claim(database: sqlite3.Connection, action_id: str, binding: Binding) -> None:
    evidence = Evidence(binding=binding, state='claimed')
    database.execute('INSERT INTO actions (id, created_at, state) VALUES (?, ?, ?)',
                     (action_id, time.time(), evidence.model_dump_json()))
    database.commit()


def complete(database: sqlite3.Connection, action_id: str) -> None:
    row = database.execute('SELECT state FROM actions WHERE id=?', (action_id,)).fetchone()
    if row is None:
        raise ValueError('Cannot complete an unclaimed action')
    evidence = Evidence.model_validate_json(row[0])
    evidence.state = 'completed'
    database.execute('UPDATE actions SET state=? WHERE id=?', (evidence.model_dump_json(), action_id))
    database.commit()


def lookup(database: sqlite3.Connection, action_id: str) -> dict[str, object]:
    row = database.execute('SELECT state FROM actions WHERE id=?', (action_id,)).fetchone()
    if row is None:
        return {'actionId': action_id, 'state': 'absent'}
    if row[0] in ('dispatched', 'completed'):
        return {'actionId': action_id, 'state': 'legacy'}
    evidence = Evidence.model_validate_json(row[0])
    # No answers, secrets, page text, or screenshots are persisted in the ledger.
    return {'actionId': action_id, 'state': evidence.state,
            'binding': json.loads(evidence.binding.model_dump_json())}
