/**
 * מסך "חיבור עוזר AI" (הכרעת בעלים 12.10.2026) — לכאן העוזר (Claude, ChatGPT…) שולח את המשתמש כשהוא מתחבר לכתובת /mcp.
 * המשתמש רואה מי מבקש ולאיזה חשבון, מתחבר אם צריך, ומאשר או מבטל. באישור: כניסת עוזר נפרדת משרת ההשתתפות
 * (POST /auth/delegate) נשלחת לשרת ה-MCP, והדפדפן חוזר לעוזר. אפשר לנתק בכל רגע: אזור אישי ⇐ עוזרי AI.
 *
 * 🔴 חלון קומפקטי (הכרעת בעלים 14.12.2026): העוזר פותח את המסך בחלון קופץ קטן באמצע המסך. לכן המסך עומד לבד,
 * בלי סרגל האתר (`main.tsx`), בכרטיס אחד ממורכז עד 400 פיקסלים: מי מבקש, לאיזה חשבון ושני כפתורים — בלי גלילה.
 * כשאין כניסה: מסך כניסה קטן ייעודי באותו חלון, ואחריו חוזרים לאישור. פירוט ההרשאות — במגירות נפתחות, סגורות.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { call } from "../lib/crowdApi";
import { InterfaceProvider } from "../lib/interfaceMode";
import { approveConnect, connectRequest, denyConnect, type ConnectRequest } from "../lib/mcp";
import { useMode } from "../lib/theme";
import { AuthForm, mask, useAction } from "./guess/Account";
import { Btn } from "./guess/ui";
import { useSession } from "./guess/useCrowd";

/** מגירה נפתחת: שורת כותרת עם +, סגורה כברירת מחדל. details/summary — מקלדת וקורא מסך מובנים. */
function Drawer({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-t border-paper-line [&_summary::-webkit-details-marker]:hidden">
      <summary className="cursor-pointer list-none flex items-center justify-between gap-3 min-h-[44px] text-sm font-bold">
        {title}
        <span aria-hidden="true" className="text-ink-soft text-lg transition-transform group-open:rotate-45">+</span>
      </summary>
      <div className="pb-3 text-sm">{children}</div>
    </details>
  );
}

/** המסגרת: חלון קטן ממורכז, בלי סרגל האתר. מצב יום/לילה נשמר (`useMode`). */
function Frame({ children }: { children: ReactNode }) {
  useMode();
  return (
    <InterfaceProvider>
      <main id="main" dir="rtl" className="min-h-[100dvh] bg-paper text-ink flex items-center justify-center p-3">
        <div className="w-full max-w-[400px] border border-paper-line rounded-theme bg-paper-card p-4 space-y-3 shadow-sm">
          <p className="text-xs text-ink-soft">בחירות 2026 · חיבור עוזר AI</p>
          {children}
        </div>
      </main>
    </InterfaceProvider>
  );
}

export default function Connect() {
  const [params] = useSearchParams();
  const r = params.get("r") ?? "";
  const session = useSession();
  const { me, token } = session;
  const [req, setReq] = useState<ConnectRequest | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const a = useAction("חיבור עוזר AI", (e) => (e instanceof Error && !("status" in e) ? e.message : null));

  useEffect(() => {
    if (!r) { setFailed("חסרה בקשת חיבור. התחילו את החיבור מתוך העוזר."); return; }
    connectRequest(r).then(setReq, (e: Error) => setFailed(e.message));
  }, [r]);

  const email = me?.emails?.find((e) => e.email)?.email ?? null;
  const who = me?.name || (email ? mask(email) : "החשבון שלי");

  return (
    <Frame>
      {failed && <p role="alert" className="text-sm bg-warn-soft text-warn rounded-theme px-3 py-2">{failed}</p>}
      {!req && !failed && <p className="text-ink-soft">טוען…</p>}

      {req && !token && (
        <section className="space-y-3" aria-labelledby="connect-login">
          <h1 id="connect-login" className="font-display text-xl leading-tight">כניסה לחשבון</h1>
          <p className="text-sm text-ink-soft">כדי לחבר את {req.client}, היכנסו לחשבון באתר. אחרי הכניסה תחזרו לכאן לאישור.</p>
          <AuthForm session={session} initial="login" />
        </section>
      )}

      {req && token && !me && <p className="text-ink-soft">טוען…</p>}

      {req && token && me && (
        <section className="space-y-3" aria-labelledby="connect-title">
          <div>
            <h1 id="connect-title" className="font-display text-xl leading-tight">{req.client} מבקש לחבר את החשבון שלכם</h1>
            <p className="text-sm text-ink-soft mt-1">החשבון: <bdi>{who}</bdi> · החזרה אל <bdi dir="ltr">{req.returnHost}</bdi></p>
            <p className="text-sm mt-1">העוזר יקרא את נתוני האתר, ויפעל בחשבון שלכם רק כשתבקשו ממנו.</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Btn kind="primary" disabled={a.busy} onClick={a.run(async () => {
              const del = await call<{ token: string; expiresAt: string }>("/auth/delegate", { token, body: { client: req.client } });
              const { redirect } = await approveConnect(r, del.token, del.expiresAt);
              window.location.assign(redirect);
              return `מחזירים אתכם אל ${req.client}…`;
            })}>אישור החיבור</Btn>
            <Btn disabled={a.busy} onClick={a.run(async () => {
              const { redirect } = await denyConnect(r);
              window.location.assign(redirect);
              return "החיבור בוטל.";
            })}>ביטול</Btn>
          </div>
          {a.view}
          <div className="border-b border-paper-line">
            <Drawer title="מה העוזר יוכל">
              <ul className="list-disc ps-5 space-y-1">
                <li>לקרוא את כל נתוני האתר ולחשב מנדטים</li>
                <li>לקרוא את הניחוש, הגושים, ההצבעה, ההיסטוריה ו"הנתונים שלי"</li>
                <li>לשמור ניחוש, גושים והצבעה, לשנות שם ושיוך, ולמחוק את ההיסטוריה — כשתבקשו ממנו</li>
                <li>לקרוא את השיחה שלכם עם צוות האתר ולכתוב בה בשמכם — כשתבקשו ממנו (ההודעה מסומנת "נכתב דרך עוזר AI")</li>
                <li>קבוצות שאתם מנהלים{me.managedGroups?.length ? ' — כל מסך "ניהול קבוצה": גרפים, ניחושי החברים ואישורם, פניות החברים, תשובות, טיוטות והשהיה, ההשוואה ומתגי הקישור (בלי שינוי הקישור; רק חברי הקבוצה, מ-50 חברים ובלי שמות)' : ""}{me.isAdmin ? ", ומסך הניהול: פניות, תשובות, טיוטות והשהיה (בלי מחיקת קבוצה, הסרת מנהלים ומפתח ה-AI)" : ""}</li>
              </ul>
            </Drawer>
            <Drawer title="מה העוזר לא יוכל">
              <ul className="list-disc ps-5 space-y-1">
                <li>לשנות סיסמה, מייל או חיבור Google</li>
                <li>למחוק את החשבון</li>
                <li>לנתק עוזרים או לחבר עוזר נוסף</li>
              </ul>
            </Drawer>
            <Drawer title="ניתוק ותוקף">
              <p>אפשר לנתק בכל רגע: אזור אישי ⇐ עוזרי AI. החיבור נשאר כל עוד משתמשים בו, ומתנתק לבד אחרי 30 יום בלי שימוש.</p>
            </Drawer>
          </div>
        </section>
      )}
    </Frame>
  );
}
