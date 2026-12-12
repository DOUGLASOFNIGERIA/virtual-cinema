import { Component, OnDestroy, OnInit, signal } from '@angular/core';
import { prefersReducedMotion } from '../core/format';

/**
 * The house opens: two velvet curtains part on first paint, a marquee line
 * glows between them, then the whole layer is removed from the DOM.
 */
@Component({
  selector: 'app-curtain',
  standalone: true,
  templateUrl: './curtain.component.html',
  styleUrl: './curtain.component.css',
})
export class CurtainComponent implements OnInit, OnDestroy {
  readonly visible = signal(true);
  private timer?: ReturnType<typeof setTimeout>;

  ngOnInit(): void {
    if (prefersReducedMotion()) {
      this.visible.set(false);
      return;
    }
    this.timer = setTimeout(() => this.visible.set(false), 2600);
  }

  ngOnDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
