// ESLint flat config (npm run lint). Catches real mistakes only (undefined
// names, unused variables, unreachable code); style is left alone and there
// is no formatter.
import js from "@eslint/js";
import globals from "globals";

// Names the extension's classic scripts put on globalThis for each other
// (root.NivX = ... in each file).
const NIV_GLOBALS = Object.fromEntries([
  "NivAccent", "NivAnswerStream", "NivAskPassages", "NivChatSites", "NivDocsReader", "NivEdgeVoice",
  "NivFileBook", "NivFileFormats", "NivFollowController", "NivGeometry", "NivGoogleAi",
  "NivHandoff", "NivHighlights", "NivTextQuality", "NivLanguage", "NivLibrary", "NivPdfBook", "NivPdfText",
  "NivReaderBook", "NivSelfUpdate", "NivStore", "NivSync", "NivTextSize", "NivUpdate"
].map(name => [name, "readonly"]));

export default [
  { ignores: ["vendor/", "node_modules/", "tests/chrome/out/", "_metadata/", "phone/node_modules/", "phone/.wrangler/"] },
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      // `catch {}` and `catch (error) {}` are used on purpose for best-effort calls.
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none", ignoreRestSiblings: true }],
      // Regular expressions here match NBSP, zero-width and BOM characters on purpose.
      "no-irregular-whitespace": ["error", { skipRegExps: true }],
      // Off: Niv strips control characters (\x00-\x1f) from text on purpose.
      "no-control-regex": "off",
      // Off: style only. Escapes like [\[\]] and \/ are kept for readability.
      "no-useless-escape": "off",
      // Off: style only. Tests match source code with literal runs of spaces.
      "no-regex-spaces": "off"
    }
  },
  {
    // The extension: classic scripts that share globals through globalThis.
    // Each script also exports itself for the node tests when `module` exists.
    files: ["*.js", "sites/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...globals.browser,
        ...globals.worker,
        ...globals.serviceworker,
        ...globals.webextensions,
        ...NIV_GLOBALS,
        // UMD: the node tests load these files with require().
        module: "readonly",
        require: "readonly"
      }
    }
  },
  {
    // The PDF reader is an ES module (it imports pdf.js).
    files: ["pdf-viewer.js"],
    languageOptions: { sourceType: "module" }
  },
  {
    // The Ask Worker on Cloudflare (an ES module).
    files: ["worker/**/*.js"],
    languageOptions: { sourceType: "module", globals: { ...globals.serviceworker } }
  },
  {
    // Niv for iPhone: the niv-read Worker (ES modules), its page and its tests.
    files: ["phone/src/**/*.js"],
    languageOptions: { sourceType: "module", globals: { ...globals.serviceworker } }
  },
  {
    files: ["phone/public/**/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser } }
  },
  {
    files: ["phone/test/**/*.js"],
    languageOptions: { sourceType: "module", globals: { ...globals.node } }
  },
  {
    files: ["tests/**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { ...globals.node } }
  },
  {
    files: ["tests/**/*.mjs", "scripts/**/*.mjs", "eslint.config.mjs"],
    languageOptions: { sourceType: "module", globals: { ...globals.node } }
  }
];
