/**
 * Where the current request came from, for audit rows.
 * OWNERSHIP: apps/api/src/events
 *
 * Most audit calls were written without passing the address and browser, so
 * the audit log couldn't say where an action (a sign-in included) came from.
 * The tRPC route now runs every request inside this scope, and emitAuditLog
 * fills both in from it when a call doesn't pass them itself.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestScope {
  ip: string;
  userAgent: string | null;
}

const scope = new AsyncLocalStorage<RequestScope>();

export function runInRequestScope<T>(value: RequestScope, fn: () => T): T {
  return scope.run({ ip: value.ip, userAgent: value.userAgent ? value.userAgent.slice(0, 512) : null }, fn);
}

export function currentRequest(): RequestScope | undefined {
  return scope.getStore();
}
