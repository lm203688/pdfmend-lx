# PdfMend
> Local PDF toolbox with optional AI summaries
Merge, split, compact, and extract text from PDFs on your device, and bring your own Gemini key for AI summaries and answers. v1 has no OCR, so text extraction reads an existing text layer. Files stay on your device. No servers, no accounts, no telemetry.
## Features
- Merge multiple PDFs on your device, in the order you choose
- Split a PDF by page range
- Compact the file structure (re-saves locally; size change depends on the source file)
- Extract text from an existing text layer (v1 has no OCR)
- AI summary and answers from the document you provide (bring your own Gemini key)
- Export processed files and extracted text (Pro)
- All files stay on your device (IndexedDB, offline first)
- Installable PWA (Windows, macOS, Linux, Android, iOS browsers)
## Privacy
All data stays on your device. No servers, no accounts, no telemetry. AI features use your own key (Google Gemini (bring your own key)): requests go directly from your browser to the provider you configure. We are not in the middle.
## Pricing
- **Free**: Unlimited local merge, split, and compact, plus up to ~20 AI summaries per month
- Free includes up to ~20 AI summaries per month.
- **Pro**: Everything in Free, unlimited AI summaries and export of processed files — $14.99.
## Install
- **PWA**: deploy to any static host and install from the browser.
- **Microsoft Store**: packaged via PWABuilder (MSIX).
## License
MIT.
