/**
 * Polyfills for modern TC39 features required by pdfjs-dist v6+
 * Specifically Map.prototype.getOrInsertComputed and Map.prototype.getOrInsert
 * which are used throughout pdf.js and pdf.worker.js.
 */

declare global {
  interface Map<K, V> {
    getOrInsert(key: K, defaultValue: V): V;
    getOrInsertComputed(key: K, callbackfn: (key: K) => V): V;
  }
  interface WeakMap<K extends object, V> {
    getOrInsert(key: K, defaultValue: V): V;
    getOrInsertComputed(key: K, callbackfn: (key: K) => V): V;
  }
}

export function installMapPolyfills() {
  if (typeof Map !== 'undefined') {
    if (typeof (Map.prototype as any).getOrInsertComputed !== 'function') {
      Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
        value: function <K, V>(this: Map<K, V>, key: K, callbackfn: (key: K) => V): V {
          if (this.has(key)) {
            return this.get(key)!;
          }
          const val = callbackfn(key);
          this.set(key, val);
          return val;
        },
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }

    if (typeof (Map.prototype as any).getOrInsert !== 'function') {
      Object.defineProperty(Map.prototype, 'getOrInsert', {
        value: function <K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
          if (this.has(key)) {
            return this.get(key)!;
          }
          this.set(key, defaultValue);
          return defaultValue;
        },
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }

  if (typeof WeakMap !== 'undefined') {
    if (typeof (WeakMap.prototype as any).getOrInsertComputed !== 'function') {
      Object.defineProperty(WeakMap.prototype, 'getOrInsertComputed', {
        value: function <K extends object, V>(this: WeakMap<K, V>, key: K, callbackfn: (key: K) => V): V {
          if (this.has(key)) {
            return this.get(key)!;
          }
          const val = callbackfn(key);
          this.set(key, val);
          return val;
        },
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }

    if (typeof (WeakMap.prototype as any).getOrInsert !== 'function') {
      Object.defineProperty(WeakMap.prototype, 'getOrInsert', {
        value: function <K extends object, V>(this: WeakMap<K, V>, key: K, defaultValue: V): V {
          if (this.has(key)) {
            return this.get(key)!;
          }
          this.set(key, defaultValue);
          return defaultValue;
        },
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
}

// Auto-run on import
installMapPolyfills();
