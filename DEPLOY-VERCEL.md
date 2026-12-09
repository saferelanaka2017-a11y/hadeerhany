# نشر الموقع على Vercel (رابط عام)

## الطريقة 1: من الطرفية
```
npm i -g vercel
npm install --legacy-peer-deps
vercel --prod
```

## الطريقة 2: عن طريق GitHub
1. ارفع محتوى هذا المجلد على مستودع GitHub.
2. من vercel.com اختر Add New > Project واستورد المستودع.
3. اضغط Deploy (الإعدادات جاهزة في vercel.json). لو طلب Install Command اكتب: npm install --legacy-peer-deps

## ملاحظات
- النطق الصوتي (/api/tts) جاهز كدالة في api/tts.js.
- الفصل المباشر (فيديو وسبورة) ورفع الفيديوهات يحتاجان سيرفر دائم (Node) أو خدمة خارجية، ولا يعملان على Vercel بدون تعديل.
- التشغيل المحلي الكامل: npm run dev (يستخدم vite.config.local.ts).
