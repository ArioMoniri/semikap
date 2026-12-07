import { Moon, Sun } from 'lucide-react';
import { readStoredTheme, setTheme, toggledTheme } from '../lib/ui/theme';
import { useResolvedTheme } from '../lib/ui/useResolvedTheme';
import { Button } from './ui/Button';

/** One-click switch between the dark and light shell themes (top bar). */
export function ThemeToggle() {
  const theme = useResolvedTheme();
  const next = toggledTheme(readStoredTheme());
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setTheme(next)}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
    >
      {theme === 'dark' ? <Sun /> : <Moon />}
    </Button>
  );
}
