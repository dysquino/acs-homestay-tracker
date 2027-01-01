import { PageHeader } from "@/components/layout/app-shell";
import { LinkButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { GuestMessageSettings } from "@/components/settings/guest-message-settings";
import { TuyaDefaults } from "@/components/tuya/access-controls";
import { NotificationSettings } from "@/components/settings/notification-settings";
import { getPaymentConfig } from "@/lib/data/payment-config";
import { listStayPreparation } from "@/lib/data/stay-preparation";

import { PaymentSettingsForm } from "./payment-settings-form";

// `getPaymentConfig` reads the access cookie; the page is per-request.
export const dynamic = "force-dynamic";

/**
 * Owner-only settings hub for guest-facing payment and stay-message details.
 */
export default async function PaymentSettingsPage() {
  const [config, stayPreparation] = await Promise.all([
    getPaymentConfig(),
    listStayPreparation(),
  ]);

  return (
    <>
      <PageHeader
        title="Settings"
        description="Notifications, payments, and the reusable details sent to guests."
      />

      <div className="space-y-8">
        <section id="notifications" className="scroll-mt-24">
          <div className="mb-3">
            <h2 className="text-lg font-semibold text-slate-900">Notifications</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Alerts on this phone for booking requests, a morning summary, and new Airbnb reservations.
            </p>
          </div>
          <Card className="max-w-xl">
            <NotificationSettings />
          </Card>
        </section>

        <section id="payments" className="scroll-mt-24">
          <div className="mb-3">
            <h2 className="text-lg font-semibold text-slate-900">Payments</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Pricing, bank details, required booking attachments, and reconciliation.
            </p>
          </div>
          <Card className="max-w-xl">
            <PaymentSettingsForm initial={config} />
          </Card>
        </section>

        {stayPreparation.tuya ? <section id="tuya-access" className="scroll-mt-24">
          <div className="mb-3"><h2 className="text-lg font-semibold text-slate-900">Door access</h2><p className="mt-0.5 text-sm text-slate-500">Booking-linked temporary passcodes and turnover safeguards.</p></div>
          <div className="mb-3"><LinkButton href="/door-access" size="sm">Manage passcodes</LinkButton></div>
          <Card className="max-w-xl"><TuyaDefaults initial={stayPreparation.tuya}/></Card>
        </section> : null}
        <section id="guest-messages" className="scroll-mt-24">
          <div className="mb-3">
            <h2 className="text-lg font-semibold text-slate-900">Guest messages</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Standard stay details and reusable messages for upcoming bookings.
            </p>
          </div>
          <Card className="max-w-3xl">
            <GuestMessageSettings initial={stayPreparation} />
          </Card>
        </section>
      </div>
    </>
  );
}
