/** The browser databases that hold one session's encryption keys. */
export const cryptoDatabasePrefix = (profileId: string): string => `dsa-signal:${profileId}`;

/** Matrix JS SDK v42 names these two databases after the prefix. */
const databases = ['matrix-sdk-crypto', 'matrix-sdk-crypto-meta'];

/** Another open connection only delays the deletion, so it is not waited for. */
export const deleteCryptoDatabases = async (profileId: string): Promise<void> => {
  await Promise.all(databases.map(name => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(`${cryptoDatabasePrefix(profileId)}::${name}`);
    request.onsuccess = () => resolve(); request.onblocked = () => resolve(); request.onerror = () => reject(new Error('crypto database not deleted'));
  })));
};
