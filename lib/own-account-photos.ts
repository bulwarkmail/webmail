import { useSyncExternalStore } from 'react';
import type { ContactPhotoRef } from '@/stores/contact-store';

/**
 * In-memory map of each signed-in login's own contact photo (by localAccountId),
 * so an account keeps showing its picture in the rail, account menu and account
 * list even when another login is active in single-account mode and the contact
 * store holds only the active login's cards.
 *
 * Cleared per login on sign-out (forgetOwnAccountPhoto) and wholly when the
 * last login signs out (clearOwnAccountPhotos).
 */
const photos = new Map<string, ContactPhotoRef | null>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function samePhotoRef(a: ContactPhotoRef | null | undefined, b: ContactPhotoRef | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if ('uri' in a && 'uri' in b) return a.uri === b.uri;
  if ('blobId' in a && 'blobId' in b) {
    return a.blobId === b.blobId
      && a.mediaType === b.mediaType
      && a.accountId === b.accountId
      && a.localAccountId === b.localAccountId;
  }
  return false;
}

/** Ensures a blob photo carries the login it belongs to so downloads use that login's client. */
function tagForLogin(loginId: string, photo: ContactPhotoRef | null): ContactPhotoRef | null {
  if (!photo || 'uri' in photo) return photo;
  if (photo.localAccountId === loginId) return photo;
  return { ...photo, localAccountId: loginId };
}

export function getOwnAccountPhoto(loginId: string | null | undefined): ContactPhotoRef | null | undefined {
  return loginId ? photos.get(loginId) : undefined;
}

export function setOwnAccountPhoto(loginId: string, photo: ContactPhotoRef | null): void {
  const tagged = tagForLogin(loginId, photo);
  if (photos.has(loginId) && samePhotoRef(photos.get(loginId), tagged)) return;
  photos.set(loginId, tagged);
  emit();
}

export function forgetOwnAccountPhoto(loginId: string): void {
  if (!photos.delete(loginId)) return;
  emit();
}

export function clearOwnAccountPhotos(): void {
  if (photos.size === 0) return;
  photos.clear();
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useOwnAccountPhoto(loginId: string | null | undefined): ContactPhotoRef | null | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (loginId ? photos.get(loginId) : undefined),
    () => undefined,
  );
}
