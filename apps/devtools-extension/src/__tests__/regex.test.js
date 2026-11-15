import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

test('regex test', () => {
    const id = "f914ec96be491c62e8513343dd44666ad11d4bd21e9587152e6c52ad23eb2a22";
    const regex = /^[a-f0-9]{64}$/;
    assert.ok(regex.test(id), 'Regex must match');
});