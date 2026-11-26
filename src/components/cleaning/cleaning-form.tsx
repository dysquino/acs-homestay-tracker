"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  CurrencyInput,
  Field,
  Input,
  Select,
  Textarea,
} from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { useIdentity } from "@/lib/identity";
import { today } from "@/lib/dates";
import { formatDateRange } from "@/lib/format";
import { knownCleaners } from "@/lib/selectors";
import { DEFAULT_CLEANING_FEE, useStore } from "@/lib/store";
import { useSubmit, type Submit } from "@/lib/use-submit";
import { payoutDateDiverges, payoutMonthLabel } from "@/lib/payout-date";
import {
  CLEANING_PAYMENT_STATUSES,
  CLEANING_STATUSES,
  type CleaningPaymentStatus,
  type CleaningRecord,
  type CleaningStatus,
} from "@/lib/types";

type FormState = {
  date: string;
  bookingId: string;
  cleanerName: string;
  status: CleaningStatus;
  paymentAmount: string;
  paymentStatus: CleaningPaymentStatus;
  notes: string;
  /** YYYY-MM-DD, or "" to leave the cleaner unpaid with no payout recorded. */
  payoutDate: string;
};

function initialState(record: CleaningRecord | null): FormState {
  if (!record) {
    return {
      date: today(),
      bookingId: "",
      cleanerName: "",
      status: "scheduled",
      paymentAmount: String(DEFAULT_CLEANING_FEE),
      paymentStatus: "unpaid",
      notes: "",
      payoutDate: "",
    };
  }
  return {
    date: record.date,
    bookingId: record.bookingId ?? "",
    cleanerName: record.cleanerName,
    status: record.status,
    paymentAmount: String(record.paymentAmount),
    paymentStatus: record.paymentStatus,
    // Pre-filled when marking a cleaner's payment as paid, since that's the
    // moment the owner knows it. Left empty if it's already recorded, so
    // re-saving an old cleaning doesn't stamp a new date on it.
    payoutDate: record.paymentStatus === "unpaid" ? today() : "",
    notes: record.notes,
  };
}

const FORM_ID = "cleaning-form";

export function CleaningForm({
  open,
  record,
  onClose,
}: {
  open: boolean;
  record: CleaningRecord | null;
  onClose: () => void;
}) {
  const submit = useSubmit();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={record ? "Edit cleaning" : "Add cleaning"}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={FORM_ID} variant="primary" loading={submit.saving} disabled={submit.saving}>
            {submit.saving ? "Saving…" : record ? "Save changes" : "Add cleaning"}
          </Button>
        </>
      }
    >
      <CleaningFields
        key={record?.id ?? "new"}
        record={record}
        onClose={onClose}
        submit={submit}
      />
    </Modal>
  );
}

function CleaningFields({
  record,
  onClose,
  submit,
}: {
  record: CleaningRecord | null;
  onClose: () => void;
  submit: Submit;
}) {
  const { bookings, cleaning, addCleaning, updateCleaning } = useStore();
  const { user } = useIdentity();
  const [form, setForm] = useState<FormState>(() => initialState(record));
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>(
    {},
  );
  const [submitError, setSubmitError] = useState<string | null>(null);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  function onPaymentStatusChange(paymentStatus: CleaningPaymentStatus) {
    setForm((current) => {
      if (paymentStatus === "not_required") {
        return {
          ...current,
          cleanerName: "",
          status: "completed",
          paymentAmount: "0",
          paymentStatus,
          payoutDate: "",
        };
      }
      if (current.paymentStatus === "not_required") {
        return {
          ...current,
          status: paymentStatus === "paid" ? "completed" : "scheduled",
          paymentAmount: String(DEFAULT_CLEANING_FEE),
          paymentStatus,
        };
      }
      return {
        ...current,
        status: paymentStatus === "paid" ? "completed" : current.status,
        paymentStatus,
      };
    });
  }

  /** Picking a booking pre-fills the date with its check-out. */
  function onPickBooking(bookingId: string) {
    const booking = bookings.find((b) => b.id === bookingId);
    setForm((f) => ({
      ...f,
      bookingId,
      date: booking ? booking.checkOut : f.date,
    }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const next: Partial<Record<keyof FormState, string>> = {};
    if (!form.date) next.date = "Date is required.";
    if (form.paymentAmount !== "" && Number(form.paymentAmount) < 0)
      next.paymentAmount = "Cannot be negative.";
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const payload = {
      date: form.date,
      bookingId: form.bookingId || null,
      cleanerName: form.cleanerName.trim(),
      status: form.status,
      paymentAmount: Number(form.paymentAmount) || 0,
      paymentStatus: form.paymentStatus,
      notes: form.notes.trim(),
      createdBy: record?.createdBy ?? user?.name ?? "Unknown",
    };

    setSubmitError(null);
    await submit.run(async () => {
      try {
        if (record) await updateCleaning(record.id, payload, form.payoutDate || undefined);
        else await addCleaning(payload, form.payoutDate || undefined);
        onClose();
      } catch {
        setSubmitError("Couldn't save this cleaning record. Please try again.");
      }
    });
  }

  const sortedBookings = [...bookings].sort((a, b) =>
    b.checkOut.localeCompare(a.checkOut),
  );

  /**
   * Only when this save actually flips the cleaner to paid. Marking an already
   * paid cleaning "done" again must not stamp a fresh payout date onto a
   * settlement that was recorded weeks ago.
   */
  const showPayout =
    form.paymentStatus === "paid" && (record?.paymentStatus ?? "unpaid") !== "paid";
  const payoutDiverges = showPayout && payoutDateDiverges(form.payoutDate, form.date);

  return (
    <form id={FORM_ID} onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" required error={errors.date}>
          {(id) => (
            <Input
              id={id}
              type="date"
              value={form.date}
              onChange={(e) => set("date", e.target.value)}
            />
          )}
        </Field>

        <Field label="Cleaner">
          {(id) => (
            <>
              <Input
                id={id}
                list="cleaner-names"
                value={form.cleanerName}
                onChange={(e) => set("cleanerName", e.target.value)}
                placeholder="Unassigned"
                disabled={form.paymentStatus === "not_required"}
                autoFocus
              />
              <datalist id="cleaner-names">
                {knownCleaners(cleaning).map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </>
          )}
        </Field>

        <Field
          label="Linked booking"
          hint="Optional — the stay this turnover follows"
          className="sm:col-span-2"
        >
          {(id) => (
            <Select
              id={id}
              value={form.bookingId}
              onChange={(e) => onPickBooking(e.target.value)}
            >
              <option value="">Not linked</option>
              {sortedBookings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.guestName} — {formatDateRange(b.checkIn, b.checkOut)}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <Field label="Status">
          {(id) => (
            <Select
              id={id}
              value={form.status}
              onChange={(e) => set("status", e.target.value as CleaningStatus)}
              disabled={form.paymentStatus === "not_required"}
            >
              {CLEANING_STATUSES.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <Field label="Payment amount" error={errors.paymentAmount}>
          {(id) => (
            <CurrencyInput
              id={id}
              value={form.paymentAmount}
              onChange={(e) => set("paymentAmount", e.target.value)}
              placeholder="0.00"
              disabled={form.paymentStatus === "not_required"}
            />
          )}
        </Field>

        <Field
          label="Payment status"
          hint={
            form.paymentStatus === "paid"
              ? "Saved as an expense (Cleaning payment). Set back to Unpaid to remove it."
              : form.paymentStatus === "not_required"
                ? "Use when nobody cleaned and no payout or expense is needed."
                : undefined
          }
        >
          {(id) => (
            <Select
              id={id}
              value={form.paymentStatus}
              onChange={(e) => onPaymentStatusChange(e.target.value as CleaningPaymentStatus)}
            >
              {CLEANING_PAYMENT_STATUSES.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>

        {showPayout ? (
          <Field
            label="Payout date"
            hint={`When ₱${(Number(form.paymentAmount) || 0).toFixed(2)} was handed to the cleaner.`}
          >
            {(id) => (
              <Input
                id={id}
                type="date"
                value={form.payoutDate}
                onChange={(e) => set("payoutDate", e.target.value)}
              />
            )}
          </Field>
        ) : null}

        {form.paymentStatus === "not_required" ? (
          <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 sm:col-span-2">
            This closes the turnover with no cleaner and no payment. It will not create an expense or appear in unpaid-cleaner reminders.
          </p>
        ) : null}

        <Field label="Notes" className="sm:col-span-2">
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="e.g. laundry, restocking needed"
            />
          )}
        </Field>
      </div>

      {payoutDiverges ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          This cleaning is dated {form.date}, but the payout date is{" "}
          {form.payoutDate}. Saving records the cleaner&apos;s money as leaving the bank
          in {payoutMonthLabel(form.payoutDate, today())}{" "}
          month — which is what reconciliation will count. If you paid them earlier,
          change the date.
        </p>
      ) : null}

      {submitError ? (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          {submitError}
        </p>
      ) : null}
    </form>
  );
}
