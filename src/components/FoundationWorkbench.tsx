/**
 * Stand-alone page (#/foundation) with both foundation-model panels, for folder-based
 * work and end-to-end tests. The viewer shell does not mount these panels yet;
 * FoundationPanel takes an optional ImageSource for when the series in view is wired in.
 */

import { Brain } from 'lucide-react';
import { FoundationBenchmarkPanel } from './FoundationBenchmarkPanel';
import { FoundationPanel } from './FoundationPanel';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/Card';

export function FoundationWorkbench() {
  return (
    <main className="min-h-screen bg-slate-50 p-4 text-tamias-ink dark:bg-slate-950 dark:text-slate-100">
      <header className="mb-4 flex items-center gap-2">
        <Brain className="h-5 w-5 text-tamias-accent" />
        <h1 className="text-base font-semibold">TAMIAS · Foundation models</h1>
        <a href="#/" className="ml-auto text-xs text-tamias-accent underline">
          Back to the viewer
        </a>
      </header>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Foundation models</CardTitle>
            <CardDescription>Encoders, world models and vision-language models, run locally.</CardDescription>
          </CardHeader>
          <CardContent>
            <FoundationPanel />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Foundation benchmark</CardTitle>
            <CardDescription>Model against model, or against its own quantisations, on the same images.</CardDescription>
          </CardHeader>
          <CardContent>
            <FoundationBenchmarkPanel />
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
