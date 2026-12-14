import { Routes } from '@angular/router';
import { authGuard } from './core/auth.guard';

export const routes: Routes = [
  {
    path: '',
    title: 'Tonight at the Cinema — Virtual Cinema Box Office',
    loadComponent: () => import('./pages/home/home.page').then((m) => m.HomePage),
  },
  {
    path: 'films',
    title: 'The Season — Virtual Cinema',
    loadComponent: () => import('./pages/films/films.page').then((m) => m.FilmsPage),
  },
  {
    path: 'showtime/:id',
    title: 'Choose your seats — Virtual Cinema',
    loadComponent: () => import('./pages/showtime/showtime.page').then((m) => m.ShowtimePage),
  },
  {
    path: 'shop',
    title: 'Concessions — Virtual Cinema',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/shop/shop.page').then((m) => m.ShopPage),
  },
  {
    path: 'market',
    title: 'The Resale Market — Virtual Cinema',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/market/market.page').then((m) => m.MarketPage),
  },
  {
    path: 'wallet',
    title: 'The Till — Virtual Cinema',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/wallet/wallet.page').then((m) => m.WalletPage),
  },
  {
    path: 'orders',
    title: 'Orders — Virtual Cinema',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/orders/orders.page').then((m) => m.OrdersPage),
  },
  {
    path: 'orders/:id',
    title: 'Order detail — Virtual Cinema',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/order-detail/order-detail.page').then((m) => m.OrderDetailPage),
  },
  {
    path: 'watch/:orderId/:ticketId',
    title: 'Now screening — Virtual Cinema',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/watch/watch.page').then((m) => m.WatchPage),
  },
  {
    path: 'login',
    title: 'Sign in — Virtual Cinema',
    loadComponent: () => import('./pages/login/login.page').then((m) => m.LoginPage),
  },
  { path: '**', redirectTo: '' },
];
