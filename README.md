# الإدارة المالية للهناجر

إعادة بناء النظام القديم (Python/Tkinter) باستخدام **Electron + React + TypeScript + Tailwind**.

## التشغيل

```bash
npm install        # أول مرة فقط
npm run dev        # وضع التطوير (يُحدَّث تلقائياً عند تعديل الكود)
npm start          # تشغيل النسخة المبنية
npm test           # اختبارات منطق العمل (59 اختباراً)
npm run dist:win   # بناء مثبّت ويندوز (.exe) — يُفضَّل تشغيله على ويندوز
npm run dist:mac   # بناء ملف .dmg للماك
```

الدخول الافتراضي: `admin` / `admin123` (يظهر تنبيه لتغييرها).

## البنية

| المسار | المحتوى |
|---|---|
| `src/main/db.ts` | قاعدة SQLite (sql.js — بدون مكتبات أصلية، تعمل على ويندوز وماك) والمخطط |
| `src/main/services/rules.ts` | قواعد الاستحقاق والتأخير والغرامة وحالة المتجر |
| `src/main/services/*.ts` | منطق العمل: المناطق/المتاجر/المستأجرون، السداد، الخزينة والجباية، الموظفون، الاستيراد |
| `src/main/print.ts` | قوالب الإيصال (أمر دفع) والتقارير |
| `src/main/backup.ts` | نسخ احتياطي مشفّر (Fernet — يقرأ أيضاً نسخ النظام القديم) |
| `src/shared/permissions.ts` | مصفوفة صلاحيات الأدوار (تُطبَّق في العملية الرئيسية) |
| `src/renderer/src/pages/*` | شاشات الواجهة |

## مكان البيانات
- قاعدة البيانات والإعدادات: `~/Library/Application Support/HangarsFinance` (ماك) أو `%APPDATA%\HangarsFinance` (ويندوز)
- النسخ الاحتياطية: `Documents/HangarsFinance Backups` (قابل للتغيير من الإعدادات)
