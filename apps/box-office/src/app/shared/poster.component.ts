import { Component, computed, input } from '@angular/core';

/**
 * A typographic one-sheet. The catalog ships no artwork files, so each film is
 * drawn from its accent colour and title — deliberate, and consistent offline.
 */
@Component({
  selector: 'app-poster',
  standalone: true,
  templateUrl: './poster.component.html',
  styleUrl: './poster.component.css',
})
export class PosterComponent {
  readonly title = input.required<string>();
  readonly accent = input<string>('#e9b44c');
  readonly eyebrow = input<string>('Virtual Cinema');
  readonly meta = input<string>('');
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly poster = input<string | null | undefined>(null);

  readonly accentColor = computed(() => this.accent() || '#e9b44c');
  readonly imageUrl = computed(() => {
    const value = this.poster();
    if (!value) return null;
    return /^(https?:)?\/\//.test(value) || value.startsWith('/') || value.startsWith('data:') ? value : null;
  });
  readonly initials = computed(() => {
    const words = this.title().split(/\s+/).filter((word) => /[a-z0-9]/i.test(word));
    return words.slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join('') || 'VC';
  });
}
