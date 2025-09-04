nano_banana_prompter
 
A minimal Chrome (MV3) extension to automate image generation on Gemini/AiStudio and download results to your Downloads folder. It runs locally in developer mode, with no network permissions and no baked‑in prompts.

Features
- Upload a CSV of targets: `aspect_ratio,prompt`.
- Uses local settings in `data/nbp_settings.json` for context and color guidance.
- Iterates prompts and auto‑downloads images to `~/Downloads/gemini-generations-2/`.
- No remote fetching, no extra permissions.

Install (Developer Mode)
1. Export your settings JSON to `data/nbp_settings.json`.
2. Export your prompts to a CSV with headers `aspect_ratio,prompt`.
3. Open `chrome://extensions` → enable Developer Mode.
4. Click “Load unpacked” and select this folder.

Usage
- Open `https://gemini.google.com/` (or `https://aistudio.google.com/`).
- Open the extension popup, upload your CSV, click “Start Generating”.
- Downloads appear under `Downloads/gemini-generations-2/`.

Config/CSV Builder
- Google Sheet template: https://docs.google.com/spreadsheets/d/1WiaFq3qS2LQLJ8XMNky69Xw3yArNlD71UrLjNfSPkCg
- Steps:
  - File → Make a copy (to your Drive).
  - Settings tab: fill the three columns (name, description, value). The sheet builds the JSON string for you; copy it to `data/nbp_settings.json`.
  - Targets tab: fill rows under headers `aspect_ratio,prompt`. File → Download → Comma‑separated values (.csv).
  - In the extension popup, upload the CSV and start.

CSV Format
- Headers: `aspect_ratio,prompt`
- Example row:
  - `1:1,"Minimal abstract composition with two shapes softly overlapping; calm, clean, spacious."`

Settings JSON (`data/nbp_settings.json`)
- Schema:
  {
    "context": {
      "target_usage": "...",
      "visual_style": "...",
      "color_tokens": {
        "main": ["Ivory", "Linen"],
        "secondary": ["Denim Blue", "Slate Blue"],
        "background": ["Oat", "Parchment"],
        "accent": ["Amber", "Marigold"]
      },
      "color_usage": "...",
      "negative_prompting": "..."
    },
    "run": { "iterations_per_combo": 1 }
  }

Notes
- The extension does not ship with any prompts. You must upload a CSV each run.
- If images are `blob:` URLs, the extension converts them client‑side before download.

Troubleshooting
- “Could not load content script”: Reload the extension and ensure the active tab is a Gemini/AiStudio URL.
- “No targets provided”: Upload a CSV before starting.
- Files not saving: Check `chrome://downloads` and the service worker console for errors.

Say Hi
- Come say hello to @vivasonico on X.

Disclaimer
- Use under your own responsibility.
