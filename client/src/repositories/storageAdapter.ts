import { saveBatch } from './sync';

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
}

export class LocalStorageAdapter implements StorageAdapter {
  getItem(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  setItem(key: string, value: string): void {
    localStorage.setItem(key, value);
  }

  removeItem(key: string): void {
    localStorage.removeItem(key);
  }

  clear(): void {
    localStorage.clear();
  }
}

export class WriteThroughStorageAdapter extends LocalStorageAdapter {
  override setItem(key: string, value: string) {
    saveBatch({ [key]: value });
  }
  override removeItem(key: string) {
    saveBatch({ [key]: null });
  }
}

export const defaultStorageAdapter: StorageAdapter = new WriteThroughStorageAdapter();
