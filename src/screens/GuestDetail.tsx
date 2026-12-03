import { useState } from 'react';
import type { BillTo, Charge, Guest, Payment, Room, Settings } from '../types';
import { COVER_CHARGE } from '../types';
import { deleteGuest, saveGuest, updateRoom } from '../storage';
import { Field, StatusBadge } from '../components/ui';
import { typeLabel } from '../rooms';
import { PaymentLines, PaymentRows } from '../components/Payments';
import { draftTotal, emptyBillTo, toPayments, type PaymentDraft } from '../payments';
import CompanyFields from '../components/CompanyFields';
import { billToErrors } from '../validation';
import IdPhotos from '../components/IdPhotos';
import { GuestPhotoView } from '../components/GuestPhoto';
import { gstState, ROOM_SAC, splitGst } from '../gst';
import { AddCharge, ChargeForm } from '../components/ChargeForm';
import RoomChange from '../components/RoomChange';
import { actor, getSession, isAdmin } from '../session';
import {
  billFor, withCharge, formatAadhaar, formatDate, formatTime, go, isDueOutToday, maskId, nowTime, rateBeforeGst, rupees, todayStr,
} from '../utils';

export default function GuestDetail({
  guest: g, guests, rooms, settings, onChanged, startCheckout,
}: {
  guest?: Guest;
  guests: Guest[];
  rooms: Room[];
  settings: Settings;
  onChanged: (msg: string) => void;
  startCheckout?: boolean; // opened from the Check-Out screen: show the confirm step straight away
}) {
  const [showId, setShowId] = useState(false);
  const [confirmOut, setConfirmOut] = useState(!!startCheckout && g?.status === 'in');
  // Check-out settlement rows start with the whole balance in cash
  const [payRows, setPayRows] = useState<PaymentDraft[]>(() => [
    { amount: g ? String(Math.abs(billFor(g).balance)) : '', mode: 'Cash' },
  ]);
  const [recording, setRecording] = useState(false);
  const [recordRows, setRecordRows] = useState<PaymentDraft[]>([{ amount: '', mode: 'Cash' }]);
  const [editingCompany, setEditingCompany] = useState(false);
  const [company, setCompany] = useState<BillTo>(() => g?.billTo ?? emptyBillTo());
  const [companyTried, setCompanyTried] = useState(false);
  // Actual check-out date and time; starts at now, can be changed if the guest left earlier
  const [outDate, setOutDate] = useState(todayStr);
  const [outTime, setOutTime] = useState(nowTime);
  const [chargeLate, setChargeLate] = useState(true);
  const [coverOpen, setCoverOpen] = useState(false);
  const [changingRoom, setChangingRoom] = useState(false);

  if (!g) return <p className="muted">Guest not found. <a href="#/">Go home</a></p>;

  const isIndian = g.nationality === 'Indian';
  const inHouse = g.status === 'in';
  const fullId = isIndian ? (g.idType === 'Aadhaar' ? formatAadhaar(g.idNumber) : g.idNumber) : g.passportNumber;
  const bill = billFor(g);
  const roomTypeLabel = typeLabel(settings, g.roomType);
  const hotelState = settings.gstin ? gstState(settings.gstin) : undefined;
  const companyState = g.billTo ? gstState(g.billTo.gstin) : undefined;
  const companyContact = g.billTo && [g.billTo.contactPerson, g.billTo.phone, g.billTo.email].filter(Boolean).join(' · ');
  // While checking out, the bill runs to the chosen check-out date; leaving after the check-out time
  // (e.g. 11:00) adds a day unless the desk lets it go
  const standardOut = g.checkOutTime || '11:00';
  const leftLate = !!outTime && outTime > standardOut;
  const lateDays = (time: string, charge: boolean) => (charge && time > standardOut ? 1 : 0);
  const closingBill = (x: Guest, date: string, time = outTime, charge = chargeLate) =>
    billFor({ ...x, status: 'out', checkOutDate: date, lateDays: lateDays(time, charge) });
  const outBill = closingBill(g, outDate);
  const restartPayment = (b: ReturnType<typeof billFor>) =>
    setPayRows([{ amount: String(Math.abs(b.balance)), mode: payRows[0]?.mode ?? 'Cash' }]);
  const outError =
    !outDate || !outTime
      ? 'Enter the check-out date and time'
      : outDate > todayStr()
        ? 'Check-out date cannot be in the future'
        : outDate < g.checkInDate || (outDate === g.checkInDate && outTime < g.checkInTime)
          ? 'Check-out cannot be before check-in'
          : '';

  const saveCharges = async (charges: Charge[], msg: string) => {
    await saveGuest({ ...g, charges });
    onChanged(msg);
  };

  const savePayments = async (payments: Payment[], msg: string) => {
    await saveGuest({ ...g, payments });
    onChanged(msg);
  };

  const recordPayment = async () => {
    const added = toPayments(recordRows, 'payment');
    if (!added.length) return;
    await savePayments([...g.payments, ...added], `Payment of ${rupees(draftTotal(recordRows))} recorded`);
    setRecording(false);
    setRecordRows([{ amount: '', mode: 'Cash' }]);
  };

  // Check-out needs the balance settled exactly; refunds are recorded as negative payments
  const due = Math.abs(outBill.balance);
  const entered = draftTotal(payRows);
  const settled = Math.abs(entered - due) < 0.01;

  // A company paying any part of the bill needs its GST details on the bill
  const COMPANY = 'Company / OTA';
  const companyErrs = companyTried ? billToErrors(company) : {};
  const companyValid = !Object.keys(billToErrors(company)).length;
  const companyPays =
    g.payments.some((p) => p.mode === COMPANY) || (due > 0 && payRows.some((r) => r.mode === COMPANY && Number(r.amount) > 0));
  const needsCompany = companyPays && !g.billTo;

  const saveCompany = async () => {
    setCompanyTried(true);
    if (!companyValid) return;
    await saveGuest({ ...g, billTo: { ...company, company: company.company.trim() } });
    setEditingCompany(false);
    onChanged('Company billing details saved');
  };

  const checkOut = async () => {
    await saveGuest({
      ...g,
      status: 'out',
      checkOutDate: outDate,
      checkOutTime: outTime,
      lateDays: lateDays(outTime, chargeLate),
      checkedOutAt: new Date().toISOString(),
      checkedOutBy: actor().by,
      checkOutShift: actor().shiftId,
      payments: [...g.payments, ...(due ? toPayments(payRows, 'checkout', outBill.balance < 0 ? -1 : 1) : [])],
      billTo: g.billTo ?? (needsCompany ? { ...company, company: company.company.trim() } : undefined),
    });
    await updateRoom(g.roomNumber, { housekeeping: 'dirty' }); // room needs cleaning before the next guest
    setConfirmOut(false);
    onChanged(`${g.fullName} checked out of room ${g.roomNumber} — bill ${g.guestNo} closed`);
  };

  // Cover charge found at check-out (damage etc.): add it, then collect the new balance
  const addCoverAtCheckout = async (c: Charge) => {
    const updated = withCharge(g, c);
    await saveGuest(updated);
    restartPayment(closingBill(updated, outDate));
    setCoverOpen(false);
    onChanged(`Cover charge of ${rupees(Number(c.amount))} added`);
  };

  const admin = isAdmin();
  const staffLine = [
    g.checkedInBy && `Checked in by ${g.checkedInBy}`,
    g.checkedOutBy && `Checked out by ${g.checkedOutBy}`,
    `Printed by ${getSession()?.user.name ?? '—'}`,
  ].filter(Boolean).join(' · ');

  const remove = async () => {
    if (!confirm(`Delete the record of ${g.fullName}? This cannot be undone.`)) return;
    await deleteGuest(g.id);
    onChanged('Record deleted');
    go('guests/all');
  };

  const rows: [string, string][] = [
    ['Mobile', g.phone],
    ['Email', g.email],
    ['Gender', g.gender],
    ['Date of birth', formatDate(g.dob)],
    ['Citizenship', isIndian ? 'Indian' : `Foreign — ${g.country}`],
    ...(!isIndian || g.idType === 'Passport'
      ? ([
          ['Passport issued', [formatDate(g.passportIssueDate), g.passportPlaceOfIssue].filter((v) => v && v !== '—').join(', ')],
          ['Passport expiry', formatDate(g.passportExpiry)],
        ] as [string, string][])
      : []),
    ...(isIndian
      ? []
      : ([
          ['Visa', `${g.visaNumber}${g.visaType ? ` (${g.visaType})` : ''}`],
          ['Visa issued', [formatDate(g.visaIssueDate), g.visaPlaceOfIssue].filter((v) => v && v !== '—').join(', ')],
          ['Visa expiry', formatDate(g.visaExpiry)],
          ['Arrived in India', formatDate(g.arrivalInIndia)],
        ] as [string, string][])),
    ['Address', [g.address, g.city, g.state, g.pincode, g.addressCountry].filter(Boolean).join(', ')],
    ['Purpose', g.purpose],
    ['Arriving from', g.arrivingFrom],
    ['Next destination', g.goingTo],
    ['Vehicle', g.vehicleNumber],
    ['Room type', roomTypeLabel],
    ['Guests', `${g.adults} adult(s), ${g.children} child(ren)`],
    ['Remarks', g.remarks],
    ['Checked in by', g.checkedInBy ?? ''],
    ['Checked out by', g.checkedOutBy ?? ''],
  ];

  return (
    <div className="stack">
      <div className="print-only print-head">
        <h2>{settings.hotelName}</h2>
        {settings.hotelAddress && <p>{settings.hotelAddress}</p>}
        {settings.gstin && <p>GSTIN: {settings.gstin}{hotelState && ` · State: ${hotelState.name} (${hotelState.code})`}</p>}
        <h3>{inHouse ? 'Guest Registration Card' : settings.gstin ? 'Tax Invoice' : 'Bill'}</h3>
        {!inHouse && (
          <p>
            Invoice no. {g.guestNo} · Date {formatDate(g.checkOutDate)}
            {hotelState && ` · Place of supply: ${hotelState.name}`}
          </p>
        )}
        {g.billTo && (
          <p className="print-billto">
            Billed to: <strong>{g.billTo.company}</strong> · GSTIN {g.billTo.gstin}
            {companyState && ` (${companyState.name})`}
            {g.billTo.address && <> · {g.billTo.address}</>}
            {companyContact && <><br />{companyContact}</>}
            <br />Guest: {g.fullName}
          </p>
        )}
        <p className="print-staff">{staffLine}</p>
      </div>

      <div className="detail-head">
        <GuestPhotoView id={g.guestPhoto} />
        <div className="room room-lg">{g.roomNumber}</div>
        <div className="grow">
          <h1>{g.fullName}</h1>
          <span className="guest-no">{g.guestNo}</span>
          <StatusBadge status={g.status} dueOut={isDueOutToday(g)} />
        </div>
      </div>

      <div className="stats">
        <div className="stat">
          <span className="stat-label">Check-in</span>
          <span className="stat-val">{formatDate(g.checkInDate)}</span>
          <span className="muted">{formatTime(g.checkInTime)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">{inHouse ? 'Check-out' : 'Checked out'}</span>
          <span className="stat-val">{g.checkOutDate ? formatDate(g.checkOutDate) : 'Not set'}</span>
          <span className="muted">{g.checkOutDate && formatTime(g.checkOutTime)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">{isIndian ? (fullId ? g.idType : 'ID proof') : 'Passport'}</span>
          {fullId ? (
            <>
              <span className="stat-val mono">
                <span className="no-print">{showId ? fullId : maskId(fullId)}</span>
                <span className="print-only">{fullId}</span>
              </span>
              <button type="button" className="link no-print" onClick={() => setShowId(!showId)}>
                {showId ? 'Hide' : 'Show full number'}
              </button>
            </>
          ) : (
            <span className="stat-val">Not given</span>
          )}
        </div>
        <div className={`stat${bill.balance > 0 ? ' stat-warn' : ''}`}>
          <span className="stat-label">{bill.balance < 0 ? 'Refund due' : 'Balance due'}</span>
          <span className="stat-val">{rupees(Math.abs(bill.balance))}</span>
          <span className="muted">Total {rupees(bill.total)}</span>
        </div>
      </div>

      {inHouse && (
        <div className="actions no-print">
          {confirmOut ? (
            <div className="confirm">
              <p>
                Check out <strong>{g.fullName}</strong> from room <strong>{g.roomNumber}</strong>?
              </p>
              <div className="form grid out-when">
                <Field label="Check-out date" error={outError}>
                  <input
                    type="date"
                    value={outDate}
                    min={g.checkInDate}
                    max={todayStr()}
                    onChange={(e) => {
                      setOutDate(e.target.value);
                      // the bill changes with the number of nights; start the payment again from the new balance
                      restartPayment(closingBill(g, e.target.value));
                    }}
                  />
                </Field>
                <Field label="Check-out time" hint="Change it if the guest left earlier">
                  <input
                    type="time"
                    value={outTime}
                    onChange={(e) => {
                      setOutTime(e.target.value);
                      restartPayment(closingBill(g, outDate, e.target.value));
                    }}
                  />
                </Field>
                {leftLate && (
                  <label className="check wide">
                    <input
                      type="checkbox"
                      checked={chargeLate}
                      onChange={(e) => {
                        setChargeLate(e.target.checked);
                        restartPayment(closingBill(g, outDate, outTime, e.target.checked));
                      }}
                    />
                    Late check-out (after {formatTime(standardOut)}) — charge 1 extra day
                  </label>
                )}
              </div>
              <BillSummary bill={outBill} payments={g.payments} hotelGstin={settings.gstin} />
              {coverOpen ? (
                <ChargeForm
                  category={COVER_CHARGE}
                  submitLabel="Add cover charge"
                  existingBillNos={g.charges.map((c) => c.billNo.toLowerCase()).filter(Boolean)}
                  onCancel={() => setCoverOpen(false)}
                  onAdd={addCoverAtCheckout}
                />
              ) : (
                <button type="button" className="link" onClick={() => setCoverOpen(true)}>
                  + Cover charge (damage, missing items…)
                </button>
              )}
              {due > 0 && (
                <div className="settle">
                  <div className="settle-head">
                    <strong>{outBill.balance > 0 ? `Collect ${rupees(due)}` : `Refund ${rupees(due)}`}</strong>
                    <span className={settled ? 'settle-ok' : 'settle-left'}>
                      {settled
                        ? '✓ Matches the balance'
                        : entered < due
                          ? `${rupees(due - entered)} still to enter`
                          : `${rupees(entered - due)} more than the balance`}
                    </span>
                  </div>
                  <PaymentRows rows={payRows} onChange={setPayRows} target={due} />
                </div>
              )}
              {needsCompany && (
                <div className="settle">
                  <strong>Company paying — GST details for the bill</strong>
                  <CompanyFields value={company} onChange={(v) => { setCompany(v); setCompanyTried(true); }} errors={companyErrs} />
                </div>
              )}
              <div className="actions">
                <button className="btn btn-ghost" onClick={() => setConfirmOut(false)}>Cancel</button>
                <button
                  className="btn btn-danger btn-xl"
                  onClick={checkOut}
                  disabled={(due > 0 && !settled) || (needsCompany && !companyValid) || !!outError}
                >
                  {due === 0 ? 'Yes, Check Out' : outBill.balance > 0 ? `Collected ${rupees(due)} — Check Out` : `Refunded ${rupees(due)} — Check Out`}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                className="btn btn-danger btn-xl"
                onClick={() => {
                  setOutDate(todayStr());
                  setOutTime(nowTime());
                  setChargeLate(true);
                  setPayRows([{ amount: String(Math.abs(bill.balance)), mode: 'Cash' }]);
                  setConfirmOut(true);
                }}
              >
                Check Out
              </button>
              <button className="btn btn-xl" onClick={() => setRecording(true)}>Record payment</button>
              <button className="btn btn-xl" onClick={() => setChangingRoom(true)}>Change room</button>
            </>
          )}
        </div>
      )}
      {changingRoom && inHouse && (
        <RoomChange
          guest={g}
          guests={guests}
          rooms={rooms}
          settings={settings}
          onCancel={() => setChangingRoom(false)}
          onDone={(msg) => {
            setChangingRoom(false);
            onChanged(msg);
          }}
        />
      )}
      {!inHouse && (
        <div className="actions no-print">
          <a className="btn btn-primary btn-xl" href={`#/again/${g.id}`}>Check in again</a>
        </div>
      )}

      <section className="card">
        <h2 className="card-title">
          Bill {g.guestNo} <span className={`badge ${inHouse ? 'badge-in' : 'badge-out'}`}>{inHouse ? 'Open' : 'Closed'}</span>
        </h2>
        {editingCompany ? (
          <div className="add-charge no-print">
            <strong>Company paying this bill</strong>
            <CompanyFields value={company} onChange={setCompany} errors={companyErrs} />
            <div className="actions">
              <button className="btn btn-ghost" onClick={() => setEditingCompany(false)}>Cancel</button>
              {g.billTo && (
                <button
                  className="btn btn-ghost danger-text"
                  onClick={async () => {
                    await saveGuest({ ...g, billTo: undefined });
                    setEditingCompany(false);
                    onChanged('Bill changed back to the guest');
                  }}
                >
                  Guest pays instead
                </button>
              )}
              <button className="btn btn-primary" onClick={saveCompany}>Save company details</button>
            </div>
          </div>
        ) : g.billTo ? (
          <div className="billto no-print">
            <span className="muted">Billed to</span>
            <strong>{g.billTo.company}</strong>
            <span className="mono">GSTIN {g.billTo.gstin}{companyState && ` · ${companyState.name}`}</span>
            {g.billTo.address && <span className="muted">{g.billTo.address}</span>}
            {companyContact && <span className="muted">{companyContact}</span>}
            {inHouse && <button className="link" onClick={() => setEditingCompany(true)}>Edit</button>}
          </div>
        ) : (
          inHouse && (
            <button className="link no-print billto-add" onClick={() => setEditingCompany(true)}>
              + Company paying? Add company GST details
            </button>
          )
        )}
        <table className="bill">
          <thead>
            <tr>
              <th>Date</th>
              <th>Bill ID</th>
              <th>Item</th>
              <th>SAC</th>
              <th className="num">Amount</th>
              {inHouse && <th className="no-print" />}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{formatDate(g.checkInDate)}</td>
              <td className="mono">{g.guestNo}</td>
              <td>
                Room {g.roomNumber} ({roomTypeLabel}): {bill.nights} night{bill.nights > 1 && 's'} × {rupees(rateBeforeGst(g))}
                {bill.inclusive && <span className="muted"> ({rupees(Number(g.ratePerNight) || 0)} incl. GST)</span>}
                {inHouse && <span className="muted"> (so far)</span>}
                {g.roomMoves.length > 0 && (
                  <span className="muted"> · shifted from {g.roomMoves.map((m) => m.from).join(', ')}</span>
                )}
              </td>
              <td className="mono">{ROOM_SAC}</td>
              <td className="num">{rupees(bill.roomTotal)}</td>
              {inHouse && <td className="no-print" />}
            </tr>
            {g.charges.map((c) => (
              <tr key={c.id}>
                <td>{formatDate(c.date)}</td>
                <td className="mono">{c.chargeNo}</td>
                <td>
                  {c.category}
                  {c.description && <span className="muted"> — {c.description}</span>}
                  {c.billNo && <span className="muted"> · slip {c.billNo}</span>}
                  {c.by && <span className="muted"> · by {c.by}</span>}
                </td>
                <td />
                <td className="num">{rupees(Number(c.amount))}</td>
                {inHouse && (
                  <td className="no-print">
                    {admin && <button
                      className="link danger-text"
                      onClick={() =>
                        confirm(`Remove bill ${c.chargeNo} (${rupees(Number(c.amount))})?`) &&
                        saveCharges(g.charges.filter((x) => x.id !== c.id), `Bill ${c.chargeNo} removed`)
                      }
                    >
                      Remove
                    </button>}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {inHouse && (
          <AddCharge
            existingBillNos={g.charges.map((c) => c.billNo.toLowerCase()).filter(Boolean)}
            onAdd={(c) => {
              const updated = withCharge(g, c);
              const added = updated.charges[updated.charges.length - 1];
              saveCharges(updated.charges, `Bill ${added.chargeNo} added — ${rupees(Number(c.amount))}`);
            }}
          />
        )}
        {recording && (
          <div className="add-charge no-print">
            <strong>Record a payment</strong>
            <PaymentRows rows={recordRows} onChange={setRecordRows} />
            <div className="actions">
              <button className="btn btn-ghost" onClick={() => setRecording(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={recordPayment} disabled={!(draftTotal(recordRows) > 0)}>
                Save payment {draftTotal(recordRows) > 0 && rupees(draftTotal(recordRows))}
              </button>
            </div>
          </div>
        )}
        <BillSummary
          bill={bill}
          payments={g.payments}
          hotelGstin={settings.gstin}
          onRemovePayment={
            inHouse && admin
              ? (p) =>
                  confirm(`Remove the ${p.mode} payment of ${rupees(Math.abs(p.amount))}?`) &&
                  savePayments(g.payments.filter((x) => x.id !== p.id), 'Payment removed')
              : undefined
          }
        />
      </section>

      {g.roomMoves.length > 0 && (
        <section className="card">
          <h2 className="card-title">Room movement · {g.roomMoves.length}</h2>
          <table className="bill">
            <thead>
              <tr><th>Date</th><th>From</th><th>To</th><th>Reason</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>{formatDate(g.checkInDate)}, {formatTime(g.checkInTime)}</td>
                <td className="muted">Check-in</td>
                <td><strong>{g.roomMoves[0].from}</strong> <span className="muted">{g.roomMoves[0].fromType}</span></td>
                <td />
              </tr>
              {g.roomMoves.map((m) => (
                <tr key={m.id}>
                  <td>{formatDate(m.date)}, {formatTime(m.time)}</td>
                  <td>{m.from}</td>
                  <td><strong>{m.to}</strong> <span className="muted">{m.toType}</span></td>
                  <td>{m.reason || <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2 className="card-title">ID proof photos</h2>
        <IdPhotos ids={g.idPhotos} />
        {inHouse && !g.idPhotos.length && (
          <a className="btn no-print" href={`#/edit/${g.id}`}>Add ID photo</a>
        )}
      </section>

      <section className="card">
        <h2 className="card-title">Details</h2>
        <dl className="details">
          {rows.filter(([, v]) => v && v !== '—').map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      {g.companions.length > 0 && (
        <section className="card">
          <h2 className="card-title">Other adults in the room</h2>
          <dl className="details">
            {g.companions.map((c, i) => (
              <div key={i}>
                <dt>{c.name}</dt>
                <dd>
                  {[
                    c.nationality === 'Foreign' ? c.country : 'Indian',
                    c.gender,
                    c.age && `${c.age} yrs`,
                    c.idNumber && `${c.nationality === 'Foreign' ? 'Passport' : c.idType} ${c.idNumber}`,
                    c.passportExpiry && `passport valid till ${formatDate(c.passportExpiry)}`,
                    c.visaNumber && `Visa ${c.visaNumber} till ${formatDate(c.visaExpiry)}`,
                  ].filter(Boolean).join(' · ')}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <div className="print-only signatures">
        <span>Guest signature</span>
        <span>Receptionist: {inHouse ? g.checkedInBy ?? getSession()?.user.name : g.checkedOutBy ?? getSession()?.user.name}</span>
      </div>

      <div className="actions no-print">
        <a className="btn" href={`#/edit/${g.id}`}>Edit details</a>
        <button className="btn" onClick={() => window.print()}>{inHouse ? 'Print registration card' : 'Print bill'}</button>
        {admin && <button className="btn btn-ghost danger-text" onClick={remove}>Delete record</button>}
      </div>
    </div>
  );
}

function BillSummary({
  bill, payments, hotelGstin, onRemovePayment,
}: {
  bill: ReturnType<typeof billFor>;
  payments: Payment[];
  hotelGstin: string;
  onRemovePayment?: (p: Payment) => void;
}) {
  const split = splitGst(bill.gst, bill.gstRate, hotelGstin);
  const gstLines = (
    <>
      <div><dt>CGST {split.half}%</dt><dd>{rupees(split.central)}</dd></div>
      <div><dt>{split.stateLabel} {split.half}%</dt><dd>{rupees(split.state)}</dd></div>
    </>
  );
  const cover = bill.cover > 0 && <div><dt>Cover charge</dt><dd>{rupees(bill.cover)}</dd></div>;
  return (
    <dl className="totals">
      {bill.roomOnly ? (
        // GST on the room only; extra bills and cover charge are added after, without GST
        <>
          <div><dt>Room charges (taxable)</dt><dd>{rupees(bill.roomTotal)}</dd></div>
          {gstLines}
          <div className="totals-sub"><dt>Room + GST {bill.gstRate}%</dt><dd>{rupees(bill.roomTotal + bill.gst)}</dd></div>
          <div><dt>Extra bills <span className="muted">(no GST)</span></dt><dd>{rupees(bill.extras)}</dd></div>
          {cover}
        </>
      ) : (
        <>
          <div><dt>Room charges</dt><dd>{rupees(bill.roomTotal)}</dd></div>
          <div><dt>Extra bills</dt><dd>{rupees(bill.extras)}</dd></div>
          {cover}
          <div className="totals-sub"><dt>Taxable value</dt><dd>{rupees(bill.taxable)}</dd></div>
          {gstLines}
          <div className="totals-sub"><dt>Total GST {bill.gstRate}%</dt><dd>{rupees(bill.gst)}</dd></div>
        </>
      )}
      <div className="totals-strong"><dt>Total</dt><dd>{rupees(bill.total)}</dd></div>
      <PaymentLines payments={payments} onRemove={onRemovePayment} />
      <div className={`totals-strong ${bill.balance > 0 ? 'due' : ''}`}>
        <dt>{bill.balance < 0 ? 'Refund to guest' : 'Balance due'}</dt>
        <dd>{rupees(Math.abs(bill.balance))}</dd>
      </div>
    </dl>
  );
}
