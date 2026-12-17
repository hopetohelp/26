import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Card } from "./ui";
import copy from "../lib/commonLegal.json";

export const SITE_EMAIL = "hopetohelp.il@gmail.com";

const sections = [
  { id: "accessibility", label: "נגישות" },
  { id: "privacy", label: "פרטיות" },
  { id: "terms", label: "תנאי שימוש" },
] as const;

export function LegalFooter() {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const content = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  function select(index: number) {
    setActive(index);
    if (content.current) content.current.scrollTop = 0;
  }
  return (
    <footer className="mt-8 flex flex-wrap justify-center items-center gap-3 border-t border-line pt-4 text-sm text-ink-soft">
      <button ref={opener} type="button" className="min-h-[44px] rounded-full border border-line px-3" aria-haspopup="dialog"
        onClick={() => { select(0); dialog.current?.showModal(); }}>{copy.label}</button>
      <dialog ref={dialog} aria-labelledby="site-legal-title" dir="rtl"
        className="m-auto h-[min(34rem,calc(100dvh-2rem))] w-[min(40rem,calc(100%-2rem))] overflow-hidden rounded-xl border border-line bg-paper-card p-0 text-ink backdrop:bg-black/45"
        onClose={() => opener.current?.focus()}>
        <div className="flex h-full flex-col px-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="sr-only" id="site-legal-title">{copy.label}</h2>
            <form method="dialog" className="ms-auto"><button type="submit" className="min-h-[44px] min-w-[44px]" aria-label="סגירה">×</button></form>
          </div>
          <div className="grid grid-cols-3 gap-1" role="tablist" aria-label="מסמכי האתר">
            {sections.map(({ id, label }, index) => <button key={id} ref={node => { tabs.current[index] = node; }}
              className="min-h-[44px] rounded-md border border-line aria-selected:border-ink"
              id={`site-tab-${id}`} aria-controls={`site-panel-${id}`} role="tab" type="button"
              aria-selected={active === index} tabIndex={active === index ? 0 : -1}
              onClick={() => select(index)} onKeyDown={event => {
                const direction = { ArrowLeft: (index + 1) % 3, ArrowRight: (index + 2) % 3, Home: 0, End: 2 };
                const target = direction[event.key as keyof typeof direction];
                if (target === undefined) return;
                event.preventDefault();
                select(target);
                tabs.current[target]?.focus();
              }}>{label}</button>)}
          </div>
          <div ref={content} className="min-h-0 flex-1 overflow-y-auto py-3">
            {sections.map(({ id }, index) => <section key={id} hidden={index !== active} role="tabpanel"
              id={`site-panel-${id}`} aria-labelledby={`site-tab-${id}`} tabIndex={0}>
              {id === "accessibility" ? <AccessibilityStatement inDialog /> : id === "privacy" ? <PrivacyPolicy inDialog /> :
                <div className="space-y-3">
                  <p>האתר פתוח לצפייה בחינם. ניחושי המשתתפים אינם סקר מייצג. לתוצאות רשמיות פנו לוועדת הבחירות המרכזית.</p>
                  {copy.terms.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                  <p>{copy.copyright}</p>
                </div>}
            </section>)}
          </div>
          {/* פס פנייה קבוע: מייל וצ׳אט רק כאן, לא בתוך הלשוניות */}
          <p className="border-t border-line py-3">נתקלתם בבעיה? פנו אלינו <Link className="underline underline-offset-2 inline-block min-h-[24px]" to="/ai" onClick={() => dialog.current?.close()}>בצ׳אט</Link> או <a className="underline underline-offset-2 inline-block min-h-[24px]" href={`mailto:${SITE_EMAIL}`}>במייל</a></p>
        </div>
      </dialog>
    </footer>
  );
}

/** מדיניות פרטיות מלאה — חובת יידוע לפי חוק הגנת הפרטיות (תיקון 13). עדכון מהותי ⇐ גם PRIVACY_POINTS ו-PRIVACY_VERSION ב-src/lib/privacy.ts */
export function PrivacyPolicy({ inDialog = false }: { inDialog?: boolean }) {
  const content = (
      <div className="text-sm space-y-3">
        <p>{copy.privacy}</p>
        <p>עודכן ב-26/10. מסירת המידע אינה חובה לפי חוק: אפשר להשתמש בכל האתר בלי חשבון, ואז הכול נשמר רק בדפדפן שלכם.</p>
        <p><strong>מה נאסף ולמה:</strong></p>
        <ul className="list-disc ps-5 space-y-1">
          <li><strong>חשבון</strong> (אם נרשמתם): מייל ושם, שמורים מוצפנים — לכניסה לחשבון, לשחזור סיסמה ולשיוך לקבוצה.</li>
          <li><strong>ניחושים והעדפות</strong>: נשמרים בחשבון כדי שתוכלו לחזור אליהם, ונכנסים לסטטיסטיקות בלי שום פרט מזהה. מנהלי קבוצות רואים רק סיכומים, ורק מ-50 משתתפים.</li>
          <li><strong>הערות ופניות לתמיכה</strong>: הטקסט, העמוד שממנו נשלחו ותשובת הצוות — כדי לענות ולתקן.</li>
          <li><strong>מונה כניסות</strong>: מזהה אקראי בדפדפן, ובשרת רק גיבוב שלו — בלי כתובת IP, שם או מיקום.</li>
          <li><strong>בדפדפן בלבד</strong>: מצב יום/לילה והגדרות תצוגה.</li>
        </ul>
        <p><strong>גורמים חיצוניים שמעבדים מידע עבור האתר:</strong> Cloudflare (אחסון האתר והנתונים), Google (כניסה עם חשבון Google, אם בחרתם בה), וספק בינה מלאכותית (Google Gemini או Anthropic) שמקבל את השאלות שנכתבות לעוזר החכם ולתמיכה, בלי מייל ובלי שם. אל תכתבו לעוזר פרטים אישיים. המידע אינו נמכר ואינו משמש לפרסום.</p>
        <p><strong>הזכויות שלכם:</strong> לעיין במידע, לתקן אותו או למחוק את החשבון וכל המידע — באזור האישי, בכל רגע. לכל בקשה אחרת בנושא פרטיות: {inDialog ? "דרכי הפנייה בפס שבתחתית החלון." : <><a href={`mailto:${SITE_EMAIL}`} dir="ltr">{SITE_EMAIL}</a>.</>}</p>
        <p><strong>אבטחה:</strong> החיבור מוצפן, המייל והשם שמורים מוצפנים, וסיסמאות נשמרות רק כגיבוב.</p>
      </div>
  );
  if (inDialog) return content;
  return <Card title="מדיניות פרטיות" id="privacy-policy" tab="about" className="max-w-3xl">{content}</Card>;
}

/** הצהרת נגישות — תקנה 35 לתקנות שוויון זכויות לאנשים עם מוגבלות (התאמות נגישות לשירות), ת"י 5568 */
export function AccessibilityStatement({ inDialog = false }: { inDialog?: boolean }) {
  const content = (
      <div className="text-sm space-y-3">
        <p>{copy.accessibility}</p>
        <p>האתר נבנה כך שיתאים לתקן הישראלי 5568 ברמה AA (המבוסס על הנחיות WCAG 2.1). עודכן ב-26/10.</p>
        <p><strong>מה הונגש:</strong></p>
        <ul className="list-disc ps-5 space-y-1">
          <li>ניווט מלא במקלדת, עם קישור "דלג לתוכן" בראש כל עמוד וסימון ברור של המיקום.</li>
          <li>מבנה כותרות וסימון שפה וכיוון (עברית, מימין לשמאל) לקוראי מסך.</li>
          <li>ניגודיות צבעים לפי התקן, במצב יום ובמצב לילה; המידע אינו מועבר בצבע בלבד.</li>
          <li>הגדלת טקסט עד 200% והתאמה לטלפון, לטאבלט ולמחשב, בלי גלילה לרוחב.</li>
          <li>כיבוי אנימציות למי שהגדיר "הפחתת תנועה" במכשיר.</li>
          <li>כל הנתונים שבגרפים מופיעים גם בטבלאות ובמספרים כתובים.</li>
        </ul>
        <p><strong>מגבלות ידועות:</strong> חלק מהגרפים האינטראקטיביים מורכבים לקריאה בקורא מסך; הנתונים שלהם זמינים בטבלאות שלידם. תמונות ראשי הרשימות מתוארות בשם הרשימה.</p>
        <p><strong>נתקלתם בבעיית נגישות?</strong> {inDialog ? "דרכי הפנייה בפס שבתחתית החלון, ונטפל בהקדם." : <>כתבו לנו ל-<a href={`mailto:${SITE_EMAIL}`} dir="ltr">{SITE_EMAIL}</a> או דרך <Link to="/ai">התמיכה</Link>, ונטפל בהקדם.</>}</p>
      </div>
  );
  if (inDialog) return content;
  return <Card title="הצהרת נגישות" id="accessibility" tab="about" className="max-w-3xl">{content}</Card>;
}
