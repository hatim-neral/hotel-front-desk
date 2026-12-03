import type { Charge, Guest, Settings } from './types';
import { COVER_CHARGE } from './types';
import { actor } from './session';

export function go(path: string) {
  location.hash = '#/' + path;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function dateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayStr(): string {
  return dateStr(new Date());
}

export function nowTime(): string {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00');
  d.setDate(d.getDate() + days);
  return dateStr(d);
}

export function nightsBetween(from: string, to: string): number {
  if (!from || !to) return 0;
  const ms = new Date(to + 'T00:00').getTime() - new Date(from + 'T00:00').getTime();
  return Math.max(0, Math.round(ms / 86_400_000));
}

export function formatDate(date: string): string {
  if (!date) return '—';
  return new Date(date + 'T00:00').toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatTime(time: string): string {
  if (!time) return '';
  const [h, m] = time.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
}

// Date + time, or a dash when no date is set (check-out date is optional)
export function formatWhen(date: string, time: string): string {
  return date ? `${formatDate(date)} ${formatTime(time)}`.trim() : 'Not set';
}

export function maskId(id: string): string {
  const clean = id.replace(/\s/g, '');
  if (clean.length <= 4) return clean;
  return '•'.repeat(clean.length - 4) + clean.slice(-4);
}

export function formatAadhaar(value: string): string {
  return value.replace(/\D/g, '').slice(0, 12).replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function isDueOutToday(g: Guest): boolean {
  return g.status === 'in' && !!g.checkOutDate && g.checkOutDate <= todayStr();
}

export function guestIdLabel(g: Guest): string {
  return g.nationality === 'Foreign' ? `Passport ${g.passportNumber}` : g.idNumber ? `${g.idType} ${g.idNumber}` : 'No ID';
}

export function matchesSearch(g: Guest, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const digits = s.replace(/\s/g, '');
  return (
    g.fullName.toLowerCase().includes(s) ||
    g.phone.includes(digits) ||
    g.roomNumber.toLowerCase() === s ||
    g.guestNo.toLowerCase().includes(s) ||
    g.idNumber.replace(/\s/g, '').toLowerCase().includes(digits) ||
    g.passportNumber.toLowerCase().includes(s)
  );
}

export function toCsv(guests: Guest[]): string {
  const cols: (keyof Guest)[] = [
    'guestNo', 'fullName', 'phone', 'email', 'gender', 'dob', 'nationality', 'country',
    'idType', 'idNumber', 'passportNumber', 'passportIssueDate', 'passportExpiry', 'passportPlaceOfIssue',
    'visaNumber', 'visaType', 'visaIssueDate', 'visaPlaceOfIssue', 'visaExpiry', 'arrivalInIndia',
    'address', 'city', 'state', 'addressCountry', 'pincode', 'purpose',
    'arrivingFrom', 'goingTo', 'vehicleNumber', 'roomNumber', 'roomType', 'adults',
    'children', 'checkInDate', 'checkInTime', 'checkOutDate', 'checkOutTime',
    'ratePerNight', 'gstRate', 'gstInclusive', 'status', 'checkedOutAt', 'remarks',
  ];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = guests.map((g) => {
    const b = billFor(g);
    return [
      ...cols.map((c) => esc(g[c])),
      esc(g.companions.map((c) => `${c.name} (${c.nationality === 'Foreign' ? `${c.country}, Passport` : c.idType} ${c.idNumber})`).join('; ')),
      esc(g.charges.map((c) => `${c.chargeNo} ${c.category} ₹${c.amount}${c.billNo ? ` (slip ${c.billNo})` : ''}`).join('; ')),
      esc(g.billTo ? `${g.billTo.company} (GSTIN ${g.billTo.gstin})` : ''),
      esc(g.payments.map((p) => `${p.amount < 0 ? 'Refund' : 'Paid'} ${p.mode} ₹${Math.abs(p.amount)} (${p.date})`).join('; ')),
      b.extras, b.subtotal, b.gst, b.total, b.paid, b.balance,
    ].join(',');
  });
  return [[...cols, 'companions', 'bills', 'billedTo', 'payments', 'extrasTotal', 'subtotal', 'gst', 'grandTotal', 'paid', 'balance'].join(','), ...rows].join('\n');
}

// Adds a bill to an open stay, giving it the next child ID: HSL000001-01, HSL000001-02, ...
// and stamping who added it.
export function withCharge(g: Guest, c: Charge): Guest {
  const last = Math.max(0, ...g.charges.map((x) => Number(x.chargeNo.split('-').pop()) || 0));
  return { ...g, charges: [...g.charges, { ...c, ...actor(), chargeNo: `${g.guestNo}-${String(last + 1).padStart(2, '0')}` }] };
}

export function rupees(n: number): string {
  return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// GST slab for a room price: up to the limit (₹7,500/night) the lower rate, above it the higher rate.
// The limit is on the price before GST, so a tariff that includes GST has the GST taken out first.
export function gstRateFor(settings: Settings, ratePerNight: string | number, inclusive = false): number {
  const rate = Number(ratePerNight) || 0;
  const beforeGst = inclusive ? (rate * 100) / (100 + settings.gstRate) : rate;
  return beforeGst > settings.gstSlabLimit ? settings.gstHighRate : settings.gstRate;
}

// Does this stay's rate per night already include GST? (Only stays taxed on the room alone can.)
export const tariffIncludesGst = (g: Pick<Guest, 'gstInclusive' | 'gstRoomOnly'>) => !!g.gstInclusive && !!g.gstRoomOnly;

// Room price per night before GST
export function rateBeforeGst(g: Pick<Guest, 'ratePerNight' | 'gstRate' | 'gstInclusive' | 'gstRoomOnly'>): number {
  const rate = Number(g.ratePerNight) || 0;
  return tariffIncludesGst(g) ? round2((rate * 100) / (100 + (g.gstRate || 0))) : rate;
}

// Running bill for a stay. While in-house, room nights are counted up to today (minimum 1).
// GST is charged on room charges only; extra bills and the cover charge have none. (Stays from before
// this rule taxed the whole bill and keep doing so.) Payments, and refunds as negatives, are taken off.
export function billFor(g: Guest) {
  // Charged per day up to the check-out time (11:00): still here after it on the last day adds a day.
  // While in-house that is judged by the clock; a closed stay keeps what was decided at check-out.
  const late = g.status === 'in' ? (nowTime() > (g.checkOutTime || '11:00') ? 1 : 0) : (g.lateDays ?? 0);
  const nights = Math.max(1, nightsBetween(g.checkInDate, g.status === 'in' ? todayStr() : g.checkOutDate) + late);
  // When the tariff includes GST, the room charges shown are the part before GST
  const inclusive = tariffIncludesGst(g);
  const roomCharged = nights * (Number(g.ratePerNight) || 0);
  const roomTotal = inclusive ? round2((roomCharged * 100) / (100 + (g.gstRate || 0))) : roomCharged;
  const amountOf = (cover: boolean) =>
    g.charges.filter((c) => (c.category === COVER_CHARGE) === cover).reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
  const extras = amountOf(false);
  const cover = amountOf(true);
  const subtotal = roomTotal + extras + cover;
  const taxable = g.gstRoomOnly ? roomTotal : subtotal;
  const gst = inclusive ? round2(roomCharged - roomTotal) : round2((taxable * (g.gstRate || 0)) / 100);
  const total = round2(subtotal + gst);
  const paid = round2(g.payments.reduce((sum, p) => sum + p.amount, 0));
  return {
    nights, roomTotal, extras, cover, subtotal, taxable, roomOnly: !!g.gstRoomOnly, inclusive,
    gstRate: g.gstRate || 0, gst, total, paid, balance: round2(total - paid),
  };
}

// Shrinks a camera photo to a readable JPEG (max 1600px) so it stays small in storage.
export function compressImage(file: File, maxSize = 1600, quality = 0.8): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read this image'));
    };
    img.src = url;
  });
}
