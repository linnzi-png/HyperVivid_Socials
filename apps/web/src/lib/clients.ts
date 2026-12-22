/**
 * Clients: how an agency keeps each client's accounts apart. A connected
 * account belongs to one client or to none, and a post goes to the accounts
 * of one client at a time. Accounts under no client count as a group of
 * their own (the agency's own accounts).
 */

export interface Client {
  id: string;
  name: string;
}

export const CLIENT_NAME_MAX = 80;
export const NO_CLIENT_LABEL = "No client";
export const MIXED_CLIENTS = "Those accounts belong to different clients. A post can go to one client's accounts at a time.";

/** True when the accounts are spread over more than one client (no client counts as one). */
export function mixesClients(accounts: { clientId: string | null }[]): boolean {
  return new Set(accounts.map((a) => a.clientId ?? "")).size > 1;
}

export interface ClientGroup<A> {
  /** The client's id, or null for accounts under no client. */
  id: string | null;
  name: string;
  accounts: A[];
}

/**
 * Accounts sorted into their clients, in the clients' order, with accounts
 * under no client (or under one that is gone) last. Empty groups are left out.
 */
export function groupByClient<A extends { clientId: string | null }>(accounts: A[], clients: Client[]): ClientGroup<A>[] {
  const known = new Set(clients.map((c) => c.id));
  const groups: ClientGroup<A>[] = clients.map((c) => ({ id: c.id, name: c.name, accounts: accounts.filter((a) => a.clientId === c.id) }));
  groups.push({ id: null, name: NO_CLIENT_LABEL, accounts: accounts.filter((a) => !a.clientId || !known.has(a.clientId)) });
  return groups.filter((g) => g.accounts.length > 0);
}

/**
 * The picked accounts after one more is ticked or unticked. Ticking an account
 * of another client starts over with that account alone, so a selection never
 * spans two clients.
 */
export function toggleAccount<A extends { id: string; clientId: string | null }>(selected: string[], accounts: A[], id: string, on: boolean): string[] {
  if (!on) return selected.filter((x) => x !== id);
  if (selected.includes(id)) return selected;
  const client = accounts.find((a) => a.id === id)?.clientId ?? null;
  const same = selected.filter((x) => (accounts.find((a) => a.id === x)?.clientId ?? null) === client);
  return [...same, id];
}

/** A client's name as it is saved: trimmed, single spaces. Null when it is empty or too long. */
export function cleanClientName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= CLIENT_NAME_MAX ? name : null;
}

/**
 * How many waiting posts would end up spanning two clients if an account moved
 * to `newClient`. `others` are the other accounts those posts go to.
 */
export function postsSplitByMove(others: { postId: string; clientId: string | null }[], newClient: string | null): number {
  return new Set(others.filter((o) => (o.clientId ?? null) !== (newClient ?? null)).map((o) => o.postId)).size;
}
