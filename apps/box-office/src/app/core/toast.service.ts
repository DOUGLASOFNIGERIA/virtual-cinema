import { Injectable, signal } from '@angular/core';

export type ToastTone = 'success' | 'error' | 'info';

export interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  detail?: string;
  code?: string;
}

/** Small queue of confirmations and failures. Errors are never swallowed. */
@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private nextId = 1;

  readonly toasts = signal<Toast[]>([]);

  push(tone: ToastTone, title: string, detail?: string, code?: string): number {
    const id = this.nextId++;
    this.toasts.update((list) => [...list, { id, tone, title, detail, code }].slice(-4));
    const timer = setTimeout(() => this.dismiss(id), tone === 'error' ? 8000 : 4500);
    this.timers.set(id, timer);
    return id;
  }

  success(title: string, detail?: string): void {
    this.push('success', title, detail);
  }

  error(title: string, detail?: string, code?: string): void {
    this.push('error', title, detail, code);
  }

  info(title: string, detail?: string): void {
    this.push('info', title, detail);
  }

  dismiss(id: number): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
    this.toasts.update((list) => list.filter((toast) => toast.id !== id));
  }
}
