import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { cryptoDatabasePrefix, deleteCryptoDatabases } from './crypto-database';

const create = (name: string) => new Promise<void>((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => { request.result.close(); resolve(); }; request.onerror = () => reject(request.error); });

it('deletes the key databases of one session and leaves the others', async () => {
  const own = cryptoDatabasePrefix('own'); const other = cryptoDatabasePrefix('other');
  for (const name of [`${own}::matrix-sdk-crypto`, `${own}::matrix-sdk-crypto-meta`, `${other}::matrix-sdk-crypto`, 'session-store']) await create(name);
  await deleteCryptoDatabases('own');
  expect((await indexedDB.databases()).map(database => database.name).sort()).toEqual([`${other}::matrix-sdk-crypto`, 'session-store']);
  await expect(deleteCryptoDatabases('own')).resolves.toBeUndefined();
});
