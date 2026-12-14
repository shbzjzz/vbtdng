type Listener = () => void;

const portfolioListeners = new Set<Listener>();
const notificationListeners = new Set<Listener>();

export function emitPortfolioChanged(): void {
  for (const fn of portfolioListeners) {
    try {
      fn();
    } catch {
      // ignore listener error
    }
  }
}

export function subscribePortfolioChanged(fn: Listener): () => void {
  portfolioListeners.add(fn);
  return () => {
    portfolioListeners.delete(fn);
  };
}

export function emitNotificationsChanged(): void {
  for (const fn of notificationListeners) {
    try {
      fn();
    } catch {
      // ignore listener error
    }
  }
}

export function subscribeNotificationsChanged(fn: Listener): () => void {
  notificationListeners.add(fn);
  return () => {
    notificationListeners.delete(fn);
  };
}
