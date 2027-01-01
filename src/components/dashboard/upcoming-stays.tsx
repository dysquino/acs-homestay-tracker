"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Button, LinkButton } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/field";
import {
  CalendarIcon,
  CheckIcon,
  CopyIcon,
} from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import {
  listStayPreparation,
  saveDoorPasscode,
} from "@/lib/data/stay-preparation";
import { today } from "@/lib/dates";
import { formatDateRange } from "@/lib/format";
import { useIdentity } from "@/lib/identity";
import { knownCleaners } from "@/lib/selectors";
import {
  messageVariables,
  previewDoorPasscode,
  containsDoorPasscodeVariable,
  renderGuestMessage,
  suggestDoorPasscode,
  type GuestMessageTemplate,
  type StayPreparationData,
} from "@/lib/stay-preparation";
import { DEFAULT_CLEANING_FEE, useStore } from "@/lib/store";
import type { Booking } from "@/lib/types";
import { verifyTuyaCodeForMessage } from "@/lib/data/tuya-actions";
import { TuyaStayControls, accessStatusLabel } from "@/components/tuya/access-controls";

const EMPTY: StayPreparationData = {
  doorPasscodes: {},
  suggestedPasscodeSuffixes: {},
  wifiName: "",
  wifiPassword: "",
  checkInTime: "2:00 PM",
  checkOutTime: "11:00 AM",
  hostSignature: "The ACs",
  templates: [],
};
const COLLAPSED = 5;

export function UpcomingStays() {
  const { bookings, cleaning } = useStore();
  const [data, setData] = useState<StayPreparationData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<Booking | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setData(await listStayPreparation());
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void listStayPreparation().then(
      (result) => {
        if (!active) return;
        setData(result);
        setLoading(false);
      },
      () => {
        if (!active) return;
        setLoadError(true);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const upcoming = useMemo(
    () => bookings.filter((booking) => booking.checkOut >= today()).sort((a, b) => a.checkIn.localeCompare(b.checkIn)),
    [bookings],
  );
  const shown = expanded ? upcoming : upcoming.slice(0, COLLAPSED);

  return (
    <>
      <Card>
        <CardHeader
          icon={CalendarIcon}
          title={`Upcoming stays${upcoming.length ? ` (${upcoming.length})` : ""}`}
          description="Add arrival details, prepare guest messages, and assign the turnover cleaner."
        />

        {loading ? (
          <p className="border-t border-slate-100 px-5 py-5 text-sm text-slate-500">Loading stay details…</p>
        ) : loadError ? (
          <div className="border-t border-slate-100 px-5 py-4">
            <p className="text-sm text-red-700">Couldn&apos;t load stay preparation details.</p>
            <Button size="sm" className="mt-2" onClick={() => void load()}>Retry</Button>
          </div>
        ) : upcoming.length === 0 ? (
          <p className="border-t border-slate-100 px-5 py-5 text-sm text-slate-500">No upcoming bookings.</p>
        ) : (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {shown.map((booking) => {
              const turnover = cleaning.find((item) => item.bookingId === booking.id);
              const hasPasscode = Boolean(data.doorPasscodes[booking.id]?.trim());
              const hasCleaner = Boolean(turnover?.cleanerName.trim());
              return (
                <li key={booking.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-44 flex-1">
                    <p className="text-sm font-medium text-slate-900">{booking.guestName}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{formatDateRange(booking.checkIn, booking.checkOut)}</p>
                    {booking.contactInfo ? <p className="mt-0.5 break-all text-xs text-slate-500">{booking.contactInfo}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <StatusPill complete={hasPasscode} label={data.tuya?.stays[booking.id] ? (hasPasscode?"Tuya verified":accessStatusLabel(data.tuya.stays[booking.id])) : hasPasscode ? "Passcode added" : "Needs passcode"} />
                    <StatusPill complete={hasCleaner} label={hasCleaner ? turnover?.cleanerName ?? "Cleaner assigned" : "Needs cleaner"} />
                  </div>
                  <Button size="sm" variant={hasPasscode && hasCleaner ? "secondary" : "primary"} onClick={() => setSelected(booking)}>
                    {hasPasscode && hasCleaner ? "View & message" : "Prepare"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-2">
          <div>
            {upcoming.length > COLLAPSED ? (
              <button type="button" onClick={() => setExpanded((value) => !value)} className="text-xs font-medium text-brand-700 hover:underline pointer-coarse:py-2">
                {expanded ? "Show fewer" : `Show all (${upcoming.length})`}
              </button>
            ) : null}
          </div>
          <LinkButton size="sm" variant="ghost" href="/payment-settings#guest-messages">
            Message settings
          </LinkButton>
        </div>
      </Card>

      {selected ? (
        <StayPreparationModal
          key={selected.id + ":" + (data.tuya?.stays[selected.id]?.status ?? "manual") + ":" + (data.tuya?.stays[selected.id]?.startAt ?? "") + ":" + (data.tuya?.stays[selected.id]?.endAt ?? "")}
          booking={selected}
          data={data}
          refreshData={load}
          onClose={() => setSelected(null)}
          onPasscodeSaved={(bookingId, value) =>
            setData((current) => ({ ...current, doorPasscodes: { ...current.doorPasscodes, [bookingId]: value } }))
          }
        />
      ) : null}
    </>
  );
}
function StatusPill({ complete, label }: { complete: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 ${complete ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
      {complete ? <CheckIcon className="h-3 w-3" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {label}
    </span>
  );
}

function StayPreparationModal({
  booking,
  data,
  refreshData,
  onClose,
  onPasscodeSaved,
}: {
  booking: Booking;
  data: StayPreparationData;
  refreshData: () => Promise<void>;
  onClose: () => void;
  onPasscodeSaved: (bookingId: string, value: string) => void;
}) {
  const { cleaning, addCleaning, updateCleaning } = useStore();
  const { user } = useIdentity();
  const turnover = cleaning.find((item) => item.bookingId === booking.id);
  const savedPasscode = data.doorPasscodes[booking.id] ?? "";
  const managedAccess = data.tuya?.stays[booking.id];
  const previewPasscode = previewDoorPasscode(savedPasscode, managedAccess?.nominatedPasscode);
  const importedSuffix = data.suggestedPasscodeSuffixes[booking.id];
  const initialPasscode = savedPasscode || (managedAccess ? "" : suggestDoorPasscode(booking, importedSuffix));
  const [passcode, setPasscode] = useState(initialPasscode);
  const [cleaner, setCleaner] = useState(turnover?.cleanerName ?? "");
  const managedCode = managedAccess && (savedPasscode || managedAccess.nominatedPasscode);
  const explicitStart = managedCode && managedAccess.earlyMinutes !== null ? managedAccess.startAt : null;
  const explicitEnd = managedCode && managedAccess.lateMinutes !== null ? managedAccess.endAt : null;
  const manilaClock = new Intl.DateTimeFormat("en-PH",{timeZone:"Asia/Manila",hour:"numeric",minute:"2-digit"});
  const manilaDate = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"});
  const effectiveCheckIn = explicitStart ? manilaClock.format(new Date(explicitStart)) : data.checkInTime;
  const effectiveCheckOut = explicitEnd ? manilaClock.format(new Date(explicitEnd)) : data.checkOutTime;
  // A crossing-midnight override is shown as the corresponding Manila date
  // in the arrival draft, without changing the actual booking dates.
  const messageBooking = {...booking,checkIn:explicitStart ? manilaDate.format(new Date(explicitStart)) : booking.checkIn,checkOut:explicitEnd ? manilaDate.format(new Date(explicitEnd)) : booking.checkOut};

  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const variables = messageVariables(
      messageBooking,
      data.wifiName,
      data.wifiPassword,
      previewPasscode,
      effectiveCheckIn,
      effectiveCheckOut,
      data.hostSignature,
    );
    return Object.fromEntries(data.templates.map((template) => [template.id, renderGuestMessage(template.body, variables)]));
  });
  const [editedDrafts, setEditedDrafts] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState<"passcode" | "cleaner" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  async function saveCode() {
    setSaving("passcode");
    setError(null);
    try {
      await saveDoorPasscode(booking!.id, passcode);
      onPasscodeSaved(booking!.id, passcode.trim());
      updateUneditedDrafts(passcode.trim());
    } catch {
      setError("Couldn’t save the passcode. Please try again.");
    } finally {
      setSaving(null);
    }
  }

  async function saveCleaner() {
    setSaving("cleaner");
    setError(null);
    try {
      if (turnover) {
        await updateCleaning(turnover.id, { cleanerName: cleaner.trim() });
      } else {
        await addCleaning({
          date: booking!.checkOut,
          bookingId: booking!.id,
          cleanerName: cleaner.trim(),
          status: "scheduled",
          paymentAmount: DEFAULT_CLEANING_FEE,
          paymentStatus: "unpaid",
          notes: "",
          createdBy: user?.name ?? "Unknown",
        });
      }
    } catch {
      setError("Couldn’t assign the cleaner. Please try again.");
    } finally {
      setSaving(null);
    }
  }

  function refreshDraft(template: GuestMessageTemplate) {
    const variables = messageVariables(
      messageBooking,
      data.wifiName,
      data.wifiPassword,
      previewPasscode,
      effectiveCheckIn,
      effectiveCheckOut,
      data.hostSignature,
    );
    setDrafts((current) => ({ ...current, [template.id]: renderGuestMessage(template.body, variables) }));
    setEditedDrafts((current) => {
      const next = new Set(current);
      next.delete(template.id);
      return next;
    });
  }

  function updateUneditedDrafts(value: string) {
    const variables = messageVariables(
      messageBooking,
      data.wifiName,
      data.wifiPassword,
      value,
      effectiveCheckIn,
      effectiveCheckOut,
      data.hostSignature,
    );
    setDrafts((current) => Object.fromEntries(data.templates.map((template) => [
      template.id,
      editedDrafts.has(template.id)
        ? current[template.id] ?? ""
        : renderGuestMessage(template.body, variables),
    ])));
  }

  async function copyMessage(templateId: string) {
    try {
      const template = data.templates.find(t=>t.id===templateId);
      if (managedAccess && containsDoorPasscodeVariable(template?.body ?? "")) {
        if (!savedPasscode) {setError("The nominated code is not verified. Do not send this draft yet.");return;}
        if (!await verifyTuyaCodeForMessage(booking.id)) {setError("The lock could not verify this passcode. Refresh status before sharing.");return;}
        const latest = await listStayPreparation();
        const fresh = latest.tuya?.stays[booking.id];
        if (latest.doorPasscodes[booking.id] !== savedPasscode || fresh?.status !== "CONFIRMED" || fresh?.startAt !== managedAccess.startAt || fresh?.endAt !== managedAccess.endAt || !savedPasscode) {
          setError("Tuya access has changed or is unverified. Refresh the stay before copying instructions.");
          return;
        }
      }
      await navigator.clipboard.writeText(drafts[templateId] ?? "");
      setCopied(templateId);
      window.setTimeout(() => setCopied((current) => (current === templateId ? null : current)), 1800);
    } catch {
      setError("Couldn’t copy the message. Select the text and copy it manually.");
    }
  }

  return (
    <Modal open title={`Prepare ${booking.guestName}’s stay`} description={formatDateRange(booking.checkIn, booking.checkOut)} onClose={onClose} wide>
      <div className="space-y-5">
        <ChecklistSection number="1" title="Add the door passcode" complete={Boolean(data.doorPasscodes[booking.id]?.trim())}>
          {data.tuya && (data.tuya.enabled || managedAccess) ? <TuyaStayControls bookingId={booking.id} data={data.tuya} code={savedPasscode} checkInTime={data.checkInTime} checkOutTime={data.checkOutTime} refresh={refreshData}/> : null}
          {!managedAccess ? <div className="flex flex-col gap-2 sm:flex-row mt-3">
            <div className="flex-1">
              <Input value={passcode} onChange={(event) => setPasscode(event.target.value)} placeholder="Enter the passcode for this stay" autoComplete="off" />
              {!savedPasscode ? (
                <p className="mt-1 text-xs text-slate-500">
                  {booking.source === "airbnb"
                    ? importedSuffix
                      ? "Suggested from Airbnb contact. Confirm the actual seven-digit code in the lock app before saving; # is the keypad terminator."
                      : "No Airbnb contact suggestion available. Enter the confirmed code manually."
                    : suggestDoorPasscode(booking)
                      ? "Suggested from the guest’s last four phone digits. Confirm the actual code in the lock app before saving."
                      : "No valid guest phone number. Enter the confirmed code manually."}
                </p>
              ) : null}
            </div>
            <Button variant="primary" loading={saving === "passcode"} disabled={saving !== null || passcode.trim() === data.doorPasscodes[booking.id]?.trim()} onClick={() => void saveCode()}>
              {saving === "passcode" ? "Saving…" : "Save passcode"}
            </Button>
          </div> : null}
        </ChecklistSection>

        <ChecklistSection number="2" title="Prepare guest messages" complete={data.templates.length > 0}>
          {data.templates.length === 0 ? (
            <p className="text-sm text-slate-500">Add a message template from the Templates button on the dashboard.</p>
          ) : (
            <div className="space-y-3">
              {data.templates.map((template) => (
                <div key={template.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800">{template.name}</p>
                    <button type="button" onClick={() => refreshDraft(template)} className="text-xs font-medium text-brand-700 hover:underline">Refresh variables</button>
                  </div>
                  {managedAccess && !savedPasscode && containsDoorPasscodeVariable(template.body) ? <p role="status" className="mb-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Draft preview only. Wait for the lock to verify the code before sending these instructions.</p> : null}
                  <Textarea rows={5} value={drafts[template.id] ?? ""} onChange={(event) => {
                    setDrafts((current) => ({ ...current, [template.id]: event.target.value }));
                    setEditedDrafts((current) => new Set(current).add(template.id));
                  }} />
                  <div className="mt-2 flex justify-end">
                    <Button size="sm" variant="primary" disabled={!!managedAccess && !savedPasscode && containsDoorPasscodeVariable(template.body)} onClick={() => void copyMessage(template.id)}>
                      {copied === template.id ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                      {copied === template.id ? "Copied" : "Copy message"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ChecklistSection>

        <ChecklistSection number="3" title="Assign the turnover cleaner" complete={Boolean(turnover?.cleanerName.trim())}>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="flex-1">
              <Input list="upcoming-stay-cleaners" value={cleaner} onChange={(event) => setCleaner(event.target.value)} placeholder="Cleaner name" />
              <datalist id="upcoming-stay-cleaners">
                {knownCleaners(cleaning).map((name) => <option key={name} value={name} />)}
              </datalist>
            </div>
            <Button variant="primary" loading={saving === "cleaner"} disabled={saving !== null || cleaner.trim() === (turnover?.cleanerName ?? "").trim()} onClick={() => void saveCleaner()}>
              {saving === "cleaner" ? "Saving…" : "Save cleaner"}
            </Button>
          </div>
        </ChecklistSection>

        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      </div>
    </Modal>
  );
}

function ChecklistSection({ number, title, complete, children }: { number: string; title: string; complete: boolean; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${complete ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
          {complete ? <CheckIcon className="h-3.5 w-3.5" /> : number}
        </span>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      </div>
      <div className="ml-8">{children}</div>
    </section>
  );
}
