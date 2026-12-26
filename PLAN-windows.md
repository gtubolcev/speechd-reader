# Plan: Firefox on Windows

Status: **not started** (2026-12-26). Deferred until there is a Windows machine
or VM to test on.

## Approach

No native host on Windows: the extension speaks through the Web Speech API
(`speechSynthesis`) as a second backend next to the Speech Dispatcher host.
Linux keeps the host, which follows the user's Speech Dispatcher settings.
The backend is chosen by `browser.runtime.getPlatformInfo().os`.

The backend lives in the background page and speaks the protocol the host
speaks, so the content script's queue and highlighting stay as they are.

| Host protocol | Web Speech |
|---|---|
| `speak` with `parts` | one utterance per part; `onstart` sends `begin` (first) and `mark` (each) |
| end of the utterances | `end` |
| `stop` | `speechSynthesis.cancel()`, then `cancel` |
| `rate` -100..100 | `utterance.rate = 3 ** (value / 100)` |
| `voice` (who would speak) | the voice chosen for the language, with `auto` if none was chosen |

Pause stays as it is now (cancel, then speak the sentences again).

## Work

1. Split `extension/background.js`: the tab bookkeeping stays, the host port
   and the Web Speech engine go behind one interface.
2. Web Speech engine: wait for `voiceschanged` before the first utterance; an
   empty voice list is an error with an explanation.
3. Voice per language in the popup: Windows has no setting like Speech
   Dispatcher's voice per language. Default: a local voice of the exact
   language, then of the base language.
4. Texts and README for Windows: no host to install, how to add voices.
5. Tests for the engine with a fake `speechSynthesis`, like `tests/test_queue.js`.
6. Test on Windows.

## Voices

- Built into Windows (OneCore): Russian Irina and Pavel; other languages come
  with language packs.
- Third-party SAPI5 voices, for example RHVoice (Russian, Ukrainian).
- The neural voices of linux-tts are not available there.

Firefox lists both kinds
(`dom/media/webspeech/synth/windows/SapiService.cpp`), sends word and sentence
boundaries, supports pause, and escapes the text, so SSML does not pass through.

## Checked

- A background page of an extension sees the voices: `speechSynthesis` listed
  265 of them in Firefox on Linux. Not checked on Windows.

## To check on Windows

- Voices are listed and speak from the background page.
- The background page is not suspended in the middle of a long reading.
- Alt+Shift switches the keyboard layout there: do the Alt+Shift+letter keys
  work, and do they leave the layout alone?
- With `privacy.resistFingerprinting` the voice list is empty: show why.

## Open decisions

- The name "Speech Dispatcher Reader" does not fit Windows.
- A permanent installation in release Firefox needs an AMO signature (an AMO
  account; unlisted self-distribution is possible). Linux needs it too.

## Rejected

A Windows native host using SAPI or WinRT: needs an installer, a registry key
(`Software\Mozilla\NativeMessagingHosts`) and a launcher script, and the
current host relies on Unix signals.
