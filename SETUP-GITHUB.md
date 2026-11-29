# Leverage Radar — אתר אמיתי עם התראות טלגרם (GitHub בלבד)

בכל יום מסחר בארה״ב, אחרי הסגירה, GitHub מושך נתוני שוק, בודק אותם, מחשב תנודתיות, יעדים ואיתותים, שולח לך התראות בטלגרם ומעדכן את האתר. זה עובד גם כשהמחשב והטלפון שלך כבויים. חינם, בלי שרת ובלי מסד נתונים.

ההקמה לוקחת בערך 10 דקות ונעשית פעם אחת.

## 1. בוט טלגרם (2 דקות)
1. בטלגרם, פתח את **@BotFather** ← שלח `/newbot` ← בחר שם. תקבל **טוקן** — העתק אותו.
2. פתח את הבוט החדש שלך ולחץ **Start**. בלי זה הבוט לא יכול לשלוח לך הודעות.

## 2. מאגר ב־GitHub (3 דקות)
1. ב־github.com צור מאגר (Repository) חדש מסוג **Public**, בשם `leverage-radar`, ריק, בלי README.
2. חלץ את קובץ ה־ZIP, ומתוך התיקייה הרץ:
   ```bash
   git init && git add . && git commit -m "Leverage Radar"
   git branch -M main
   git remote add origin https://github.com/<שם-המשתמש-שלך>/leverage-radar.git
   git push -u origin main
   ```
   (או דרך GitHub Desktop: Add existing repository ← Publish.)

## 3. סודות (2 דקות)
במאגר: **Settings ← Secrets and variables ← Actions ← New repository secret**

| שם | ערך | חובה? |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | הטוקן מ־BotFather | ✅ |
| `TELEGRAM_CHAT_ID` | ראה למטה | ✅ |
| `TIINGO_API_KEY` | מפתח חינמי מ־tiingo.com (הנתונים האמינים ביותר). בלעדיו: Yahoo ואז Stooq | מומלץ |
| `HOLDINGS` | למשל `QLD:300,TQQQ:400` — שולח התראה כשהתיק שלך בפועל חורג מהרצועה ביום האיזון | רשות |

**איך משיגים את ה־Chat ID:** לשונית Actions ← **Daily update** ← Run workflow ← בחר `find-chat-id` ← פתח את הלוג. העתק את המספר שמופיע אחרי `CHAT ID:` לסוד `TELEGRAM_CHAT_ID`.

רשות: בלשונית **Variables** הגדר `ALERT_STRATEGIES` = `rv15_adaptive,rv20_conservative` כדי לקבל התראות על שתי האסטרטגיות. ברירת המחדל היא RV15 בלבד.

## 4. הפעלת האתר (דקה)
**Settings ← Pages ← Build and deployment ← Source: GitHub Actions**

## 5. הרצה ראשונה (2 דקות)
1. Actions ← **Daily update** ← Run workflow ← `test-telegram`. אמורה להגיע הודעת בדיקה בטלגרם.
2. Actions ← **Daily update** ← Run workflow ← `update`. זה טוען את כל ההיסטוריה (QQQ מ־1999) ורושם את האיתותים ההיסטוריים.
3. **Deploy site** רץ לבד כשזה מסתיים. האתר יהיה בכתובת:
   `https://<שם-המשתמש-שלך>.github.io/leverage-radar/`
4. באייפון: Safari ← שיתוף ← **הוסף למסך הבית**.

זהו. מעכשיו הכל רץ אוטומטית בכל יום מסחר.

## מתי מגיעות התראות
- **בכל יום איזון בסוף חודש:** איתות רשמי (`Monthly Rebalance Signal`) או אישור `HOLD`. הביצוע בפתיחת יום המסחר הבא.
- **במהלך החודש (Early Warning):** RV15 חוצה 25% או 30%, שינוי ביעד של 20 נקודות אחוז ומעלה, או התפרצות תנודתיות.
- **נתונים ישנים או לא תקינים:** התראה, ולא מופק איתות חדש.
- כל אירוע נשלח פעם אחת בלבד.

## חשוב לדעת
- שעות הריצה (UTC): ‏22:20 ריצה ראשית, 23:50 ו־02:35 ריצות גיבוי. לפעמים GitHub מאחר בכמה דקות. התהליך מזהה לבד את יום המסחר הנכון בניו יורק, כולל שעון קיץ, חגים וימים מקוצרים, ולא יעשה שום דבר פעמיים.
- אם שמירת הנתונים נכשלת עם שגיאת הרשאות: Settings ← Actions ← General ← Workflow permissions ← **Read and write**.
- GitHub מכבה ריצות מתוזמנות במאגר שאין בו פעילות 60 יום. שמירת הנתונים היומית נחשבת פעילות, אז זה לא אמור לקרות.
- האתר ציבורי, אבל יש בו רק נתוני שוק ואיתותים. התיק האישי שלך נשמר רק בדפדפן שלך, והסוד `HOLDINGS` לא נחשף.
- האיתותים נשמרים לתמיד ולא משתנים בדיעבד.
