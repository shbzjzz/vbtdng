import { Download, Share, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { canInstall, isInstalled, isIOS, promptInstall } = usePWAInstall();
  const [showIOSHint, setShowIOSHint] = useState(false);

  if (isInstalled) {
    return (
      <div className="inline-flex items-center gap-2 text-xs text-emerald-400">
        <Smartphone className="h-3.5 w-3.5" />
        <span>Installed as standalone app</span>
      </div>
    );
  }

  if (canInstall) {
    return (
      <button
        type="button"
        onClick={() => void promptInstall()}
        className="h-9 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={() => setShowIOSHint(!showIOSHint)}
          className="h-9 px-3.5 rounded-lg bg-[#171E27] border border-white/12 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Share className="h-3.5 w-3.5 text-emerald-400" />
          <span>Install on iOS</span>
        </button>
        {showIOSHint && (
          <p className="text-[11px] text-slate-400">
            Tap the Safari Share icon and select &ldquo;Add to Home Screen&rdquo;.
          </p>
        )}
      </div>
    );
  }

  return (
    <span className="text-xs text-slate-500">
      Install available via browser menu when served over HTTPS.
    </span>
  );
}
