# Einbürgerungstest Trainer

A static, bilingual German/English flashcard application for the 300 general questions supplied in the Excel workbook.

## Features
- Random continuous flashcard deck with Previous / Next navigation.
- German and English question text and answer choices.
- Answer feedback after selection; correct answer and explanation are expandable after checking.
- Five correct answers per question mark it as learned.
- Local progress tracking, mistake filter, learned/unlearned filters and bookmarks.
- Progress export/import as JSON for moving progress between devices.
- 30-question general-question practice simulation.
- Included image assets for the five image questions.
- Responsive layout for desktop and mobile.

## Deploy on GitHub Pages
1. Create a new GitHub repository, for example `einburgerungstest-trainer`.
2. Upload **all files and folders inside this project folder** to the repository root. Do not upload only the ZIP file.
3. In the repository, open **Settings → Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**.
5. Select branch `main` and folder `/ (root)`, then Save.
6. Wait for GitHub Pages to publish. Your site URL will look like:
   `https://YOUR-USERNAME.github.io/einburgerungstest-trainer/`

## Important notes
- GitHub Pages is static hosting. The app saves progress in the browser's local storage on the device/browser where you use it.
- Use **Fortschritt exportieren** on one device and **Importieren** on another to transfer progress.
- The current Excel file contains 300 general questions only. It does not contain the 10 Mecklenburg-Vorpommern state-specific questions, so the 30-question practice simulation is not a complete official 33-question exam simulation.
- The application fetches `data/questions.json`; use GitHub Pages or a local web server to run it. Opening `index.html` directly with a `file://` URL may prevent the browser from loading the JSON file.
- Image paths have been converted to relative paths in the `images/` folder. Original Windows paths are not used.
- The supplied question text, translations, answers and explanations are retained from the workbook. Review the content against the official catalogue before relying on it for an examination.
