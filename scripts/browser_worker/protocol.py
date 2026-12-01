"""Runtime validation from the generated, authoritative wire specification."""
from __future__ import annotations

import json
from pathlib import Path

from jsonschema import Draft202012Validator, validate
from pydantic import TypeAdapter


def object_value(value: object) -> dict[str, object]:
    return TypeAdapter(dict[str, object]).validate_python(value, strict=True)


SPEC = object_value(json.loads(Path(__file__).with_name('protocol.schema.json').read_text()))
VERSION = SPEC['version']


def validate_request(value: object) -> dict[str, object]:
    validate(value, object_value(SPEC['request']), cls=Draft202012Validator)
    request = object_value(value)
    command = request['command']
    if not isinstance(command, str):
        raise TypeError('Expected command')
    validate(request['payload'], object_value(object_value(SPEC['payloads'])[command]), cls=Draft202012Validator)
    return request


def validate_result(command: str, value: object) -> None:
    validate(value, object_value(object_value(SPEC['results'])[command]), cls=Draft202012Validator)
    if command in {'navigate', 'snapshot', 'scroll', 'history', 'switch_tab', 'open_tab'}:
        validate_observation(value)
    elif command in {'act', 'key', 'navigate_effect'}:
        validate_observation(object_value(value)['observation'])


def validate_observation(value: object) -> None:
    observation = object_value(value)
    fields = TypeAdapter(list[str]).validate_python(SPEC['observationIdentityFields'])
    for field in fields:
        entries = TypeAdapter(list[dict[str, object]]).validate_python(observation[field])
        identities = [entry['id'] for entry in entries]
        if len(identities) != len(set(TypeAdapter(list[str]).validate_python(identities))):
            raise ValueError('Duplicate observation identity')
