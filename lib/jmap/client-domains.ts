/**
 * Flat client methods backed by one instance of each domain per login.
 * A domain exposes prototype methods. Use # methods for private helpers
 * (TypeScript's private modifier alone disappears at runtime).
 */
type Registry = Record<string, new (host: never) => object>;
type Instances<R extends Registry> = { [K in keyof R]: InstanceType<R[K]> };
type Methods<T, Hidden extends string> = T extends unknown ? {
  [K in keyof T as T[K] extends (...args: never[]) => unknown ? Exclude<K, Hidden> : never]: T[K];
} : never;
type Intersection<T> = (T extends unknown ? (value: T) => void : never) extends (value: infer I) => void ? I : never;

export type DomainMethods<R extends Registry, Hidden extends string = never> =
  Intersection<Methods<InstanceType<R[keyof R]>, Hidden>>;

export function createDomains<H, R extends Record<string, new (host: H) => object>>(registry: R, host: H): Instances<R> {
  return Object.fromEntries(Object.entries(registry).map(([key, Steps]) => [key, new Steps(host)])) as Instances<R>;
}

/** Match a class method's descriptor so overrides, spies and enumeration work as usual. */
export function defineMethod<C extends object>(prototype: C, name: string, method: (this: C, ...args: unknown[]) => unknown): void {
  if (name in prototype) throw new Error(`Duplicate JMAP method ${name}`);
  Object.defineProperty(prototype, name, { configurable: true, writable: true, value: method });
}

export function installDomains<C extends object, R extends Registry>(
  prototype: C,
  registry: R,
  instances: (client: C) => Instances<R>,
  internal: readonly string[] = [],
): void {
  for (const [key, Steps] of Object.entries(registry)) {
    for (const name of Object.getOwnPropertyNames(Steps.prototype)) {
      if (name === 'constructor' || internal.includes(name)) continue;
      if (typeof Object.getOwnPropertyDescriptor(Steps.prototype, name)?.value !== 'function') continue;
      defineMethod(prototype, name, function (...args) {
        const steps = instances(this)[key];
        return Reflect.apply(Reflect.get(steps, name), steps, args);
      });
    }
  }
}
