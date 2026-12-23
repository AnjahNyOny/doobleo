// Sauvegarde des prises dans IndexedDB : recharger la page ne doit pas les perdre.

export interface Take {
  blob: Blob
  /** Position du début de l'enregistrement dans la scène. */
  startMs: number
}

const DB_NAME = 'doobleo-takes'
const STORE = 'takes'

const openDb = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

const run = async <T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | undefined> => {
  try {
    const db = await openDb()
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const request = action(tx.objectStore(STORE))
      tx.oncomplete = () => {
        db.close()
        resolve(request.result)
      }
      tx.onerror = () => {
        db.close()
        reject(tx.error)
      }
    })
  } catch (e) {
    // Navigation privée ou quota atteint : la partie continue sans sauvegarde
    console.warn('Sauvegarde locale des prises indisponible', e)
    return undefined
  }
}

// `session` identifie une partie : code du salon + numéro de manche
export const saveTake = (session: string, lineId: string, take: Take) =>
  run('readwrite', (store) => store.put(take, `${session}/${lineId}`))

export const deleteTake = (session: string, lineId: string) =>
  run('readwrite', (store) => store.delete(`${session}/${lineId}`))

export const loadTake = (session: string, lineId: string) =>
  run<Take | undefined>('readonly', (store) => store.get(`${session}/${lineId}`))

/** Efface toutes les prises de l'appareil (elles ne servent plus une fois envoyées). */
export const clearTakes = () => run('readwrite', (store) => store.clear())
