export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const { testConnection } = await import('./server/config/db.js');
  if (!await testConnection()) return;

  const { initDb } = await import('./server/config/dbInit.js');
  await initDb();
}
