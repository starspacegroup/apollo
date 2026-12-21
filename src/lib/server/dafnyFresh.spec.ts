import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODULES, compile } from '../../../scripts/build-dafny.mjs';

function hasDafny(): boolean {
	try {
		execFileSync('dafny', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

/**
 * The compiled cores are committed, so a build does not need Dafny. This is
 * what keeps them honest: where Dafny is installed, each `.dfy` is verified
 * and compiled again and must come out as the file that is committed. An edit
 * to a proof without `npm run build:dafny`, or an edit to the generated file
 * by hand, fails here.
 */
describe.skipIf(!hasDafny())('the proved cores are the ones that ship', () => {
	for (const m of MODULES) {
		it(`${m.out} is ${m.source}, compiled`, () => {
			expect(readFileSync(join(process.cwd(), m.out), 'utf8')).toBe(compile(m));
		}, 180_000);
	}
});
