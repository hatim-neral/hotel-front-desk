// From 26 Nov to 3 Dec 2026 the site saved everything in an online database (Firebase project
// hotel-sea-lord). The site is back to saving on this computer only; this copies what was saved
// online onto this computer once, so no bill, payment or photo from those days is lost.
// The online copy is left as it is. Firebase is loaded only while copying.
import type { CashEntry, Guest, Room, Settings, Shift } from './types';
import { firebaseConfig } from './firebaseConfig';
import {
  deleteCashEntry, deleteGuest, guestNoValue, listGuests, loadSettings, saveCashEntry, saveGuest, savePhoto, saveRooms, saveSettings, saveShift,
} from './storage';

const DONE_KEY = 'hotel.fromOnline.v1';
const ADMIN_EMAIL = 'abhinav@desk.example.com';

export function onlineCopyDone(): boolean {
  try {
    return !!localStorage.getItem(DONE_KEY);
  } catch {
    return true;
  }
}

type Row = Record<string, unknown> & { id: string; deleted?: boolean };

// Returns a short summary of what was copied, or throws with a message for the desk.
export async function copyFromOnline(password: string): Promise<string> {
  const [{ initializeApp, deleteApp }, authLib, fs] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]);
  const app = initializeApp(firebaseConfig, `copy-${Date.now()}`);
  try {
    const auth = authLib.initializeAuth(app, { persistence: authLib.inMemoryPersistence });
    try {
      await authLib.signInWithEmailAndPassword(auth, ADMIN_EMAIL, password);
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      throw new Error(code.includes('network') ? 'No internet — connect and try again' : 'Wrong password for the online database');
    }
    const db = fs.getFirestore(app);
    const read = async (name: string): Promise<Row[]> =>
      (await fs.getDocs(fs.collection(db, name))).docs.map((d) => {
        const { updatedAt: _u, ...rest } = d.data(); // eslint-disable-line @typescript-eslint/no-unused-vars
        return { ...rest, id: (rest.id as string) ?? d.id };
      });
    const [guests, cash, shifts, rooms, photos, settingsDoc, counterDoc] = await Promise.all([
      read('guests'), read('cashbook'), read('shifts'), read('rooms'), read('photos'),
      fs.getDoc(fs.doc(db, 'settings', 'hotel')), fs.getDoc(fs.doc(db, 'meta', 'counter')),
    ]);

    // Photos first, so every copied stay finds its ID photos
    for (const p of photos) if (!p.deleted && typeof p.data === 'string') await savePhoto(p.id, p.data);
    for (const g of guests) await (g.deleted ? deleteGuest(g.id) : saveGuest(g as unknown as Guest));
    for (const c of cash) await (c.deleted ? deleteCashEntry(c.id) : saveCashEntry(c as unknown as CashEntry));
    for (const s of shifts) if (!s.deleted) await saveShift(s as unknown as Shift);
    const liveRooms = rooms.filter((r) => !r.deleted && r.number) as unknown as Room[];
    if (liveRooms.length) await saveRooms(liveRooms.map(({ number, type, housekeeping }) => ({ number, type, housekeeping })));

    // Settings from online, and bill numbers carry on after the highest one used anywhere
    const local = await loadSettings();
    const online = settingsDoc.exists() ? (settingsDoc.data() as Partial<Settings> & { updatedAt?: unknown }) : {};
    delete online.updatedAt;
    const highest = Math.max(0, ...(await listGuests()).map((g) => guestNoValue(g.guestNo)));
    const counter = Number(counterDoc.get('next')) || 0;
    await saveSettings({ ...local, ...online, nextGuestNo: Math.max(local.nextGuestNo, counter, highest + 1) });

    await authLib.signOut(auth);
    localStorage.setItem(DONE_KEY, new Date().toISOString());
    const stays = guests.filter((g) => !g.deleted).length;
    return `Copied ${stays} stay${stays === 1 ? '' : 's'} and ${photos.filter((p) => !p.deleted).length} photos from the online database`;
  } finally {
    await deleteApp(app);
  }
}
