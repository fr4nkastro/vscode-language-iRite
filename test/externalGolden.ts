/**
 * Directory of external golden data (a real project outside this repo), named only by an
 * environment variable. There is never a default path: unset or empty means the golden
 * tests that need it are skipped, so `npm test` depends on the repository alone.
 */
export function externalDir(envName: string): string | undefined {
	const value = process.env[envName];
	return value ? value : undefined;
}
