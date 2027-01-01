import base from './styles/base.css' with { type: 'text' };
import library from './styles/library.css' with { type: 'text' };
import inspect from './styles/inspect.css' with { type: 'text' };
import chat from './styles/chat.css' with { type: 'text' };
import settings from './styles/settings.css' with { type: 'text' };
import progress from './styles/progress.css' with { type: 'text' };
import capture from './styles/capture.css' with { type: 'text' };
import overlays from './styles/overlays.css' with { type: 'text' };

export const STYLES = [base, library, inspect, chat, settings, progress, capture, overlays].join('\n');
