import { expect, it } from 'vitest';
import { promptFingerprint, SITE_EDIT_PROMPT } from './prompts';
import lock from './prompts.lock.json';

/**
 * This fails when the prompt or the block catalogue changed. Raise SITE_EDIT_PROMPT.version, copy the new values into
 * prompts.lock.json and, once live results exist (DG-07), run the evals again: the old results no longer apply.
 */
it('the prompt and answer schema are the locked version', () => {
  expect({
    [SITE_EDIT_PROMPT.id]: {
      version: SITE_EDIT_PROMPT.version,
      typed: promptFingerprint('typed'),
      json: promptFingerprint('json'),
    },
  }).toEqual(lock);
});
