import type { ObjectFoilLook } from './objectFoil.js';
import type { PartRelief } from './partRelief.js';

export type SavedModel = { glb: Blob; sample?: never } | { sample: 'medaillon'; glb?: never };
export interface SavedMaterialX { files: readonly File[]; material: string }
export type SavedObject = SavedModel & {
  id: string;
  name: string;
  sizeMM: number;
  /** Variante de matières (absente : celle par défaut). */
  variant?: number;
  looks: (ObjectFoilLook | null)[];
  reliefs?: (PartRelief | null)[];
  /** Matière MaterialX par pièce : fichiers du document (le .mtlx ou l'archive en tête) et matière choisie. */
  materialX?: (SavedMaterialX | null)[];
  updatedAt: number;
};

/** The source file and its settings are committed together in one IndexedDB record. */
export class ObjectLibrary {
  private connection?: Promise<IDBDatabase>;

  private open(): Promise<IDBDatabase> {
    this.connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('studio-imported-objects', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('objects', { keyPath: 'id' });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); this.connection = undefined; };
        resolve(db);
      };
    }).catch(error => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }

  private async run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('objects', mode);
      const request = action(tx.objectStore('objects'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(request.error ?? tx.error ?? new Error('Stockage interrompu.'));
    });
  }

  async list(): Promise<Pick<SavedObject, 'id' | 'name' | 'updatedAt'>[]> {
    const items = await this.run<SavedObject[]>('readonly', store => store.getAll());
    return items.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): Promise<SavedObject | undefined> {
    return this.run('readonly', store => store.get(id));
  }

  async save(object: SavedObject): Promise<void> {
    await this.run('readwrite', store => store.put(object));
  }
}
