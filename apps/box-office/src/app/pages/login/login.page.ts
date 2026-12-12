import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService, asUiError } from '../../core/api.service';
import { safeReturnUrl } from '../../core/auth.guard';
import { InventoryService } from '../../core/inventory.service';
import { ToastService } from '../../core/toast.service';
import { WalletService } from '../../core/wallet.service';

const DEMO = [
  { handle: 'ada', name: 'Ada', note: 'Funded wallet · collector' },
  { handle: 'mira', name: 'Mira', note: 'Gift inbox' },
  { handle: 'tobi', name: 'Tobi', note: 'Market buyer' },
  { handle: 'staff', name: 'Staff', note: 'Box office desk' },
];

@Component({
  selector: 'app-login-page',
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './login.page.html',
  styleUrl: './login.page.css',
})
export class LoginPage {
  private readonly api = inject(ApiService);
  private readonly wallet = inject(WalletService);
  private readonly inventory = inject(InventoryService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toasts = inject(ToastService);

  readonly demo = DEMO;
  readonly loading = signal(false);
  readonly error = signal<{ code: string; message: string } | null>(null);
  readonly showPassword = signal(false);
  readonly returnUrl = safeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));

  readonly form = inject(FormBuilder).nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required]],
  });

  fillDemo(handle = 'ada'): void {
    this.form.setValue({
      email: `${handle}@virtualcinema.example`,
      password: 'Cinema!2345',
    });
    this.error.set(null);
  }

  async submit(): Promise<void> {
    if (this.loading()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.error.set({ code: 'CHECK_FIELDS', message: 'Enter your email and password to continue.' });
      return;
    }

    this.loading.set(true);
    this.error.set(null);
    const { email, password } = this.form.getRawValue();

    try {
      const session = await this.api.signIn(email, password);
      await Promise.all([this.wallet.refresh(), this.inventory.refresh()]);
      this.toasts.success(`Welcome back, ${session.user.displayName.split(' ')[0]}.`, 'The house is open.');
      await this.router.navigateByUrl(this.returnUrl);
    } catch (error) {
      const ui = asUiError(error);
      this.error.set({ code: ui.code, message: ui.message });
    } finally {
      this.loading.set(false);
    }
  }
}
