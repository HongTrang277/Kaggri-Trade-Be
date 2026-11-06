/** E2E suites clean records: refuse a URL whose database is not explicitly named for tests. */
export function testDatabaseUrl(): string | undefined {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) return undefined;
  const database = decodeURIComponent(new URL(value).pathname.slice(1));
  if (!/(^|[_-])test([_-]|$)/i.test(database)) throw new Error('TEST_DATABASE_URL must target an isolated database with test in its name');
  return value;
}
