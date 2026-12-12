import { Component, DestroyRef, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs/operators';
import { ApiService } from './core/api.service';
import { InventoryService } from './core/inventory.service';
import { WalletService } from './core/wallet.service';
import { money } from './core/format';
import { CurtainComponent } from './shared/curtain.component';
import { ToastsComponent } from './shared/toasts.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, CurtainComponent, ToastsComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  readonly auth = inject(ApiService);
  readonly wallet = inject(WalletService);
  private readonly inventory = inject(InventoryService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly menuOpen = signal(false);
  readonly money = money;
  private lastWalletLoad = 0;

  constructor() {
    const subscription = this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd))
      .subscribe(() => {
        this.menuOpen.set(false);
        this.syncWallet();
      });
    this.destroyRef.onDestroy(() => subscription.unsubscribe());
    this.syncWallet();
  }

  /** Keep the header balance honest after purchases, without polling. */
  private syncWallet(): void {
    if (!this.auth.signedIn()) {
      this.wallet.reset();
      this.inventory.reset();
      this.lastWalletLoad = 0;
      return;
    }
    if (Date.now() - this.lastWalletLoad < 8000) return;
    this.lastWalletLoad = Date.now();
    void this.wallet.refresh();
    void this.inventory.refresh();
  }

  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  async signOut(): Promise<void> {
    this.menuOpen.set(false);
    await this.auth.signOut();
    this.wallet.reset();
    this.inventory.reset();
    await this.router.navigate(['/']);
  }
}
