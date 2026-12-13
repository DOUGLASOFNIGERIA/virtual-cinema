import { createRouter, createWebHistory } from "vue-router";
import { api } from "./api";

const router = createRouter({
  // BASE_URL is "/" in dev and "/party/" when built into the unified site.
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior() {
    return { top: 0 };
  },
  routes: [
    {
      path: "/",
      name: "lounge",
      component: () => import("./views/LoungeView.vue"),
      meta: { title: "The Lounge" },
    },
    {
      path: "/join/:token",
      name: "join",
      component: () => import("./views/JoinView.vue"),
      meta: { title: "You’re invited" },
    },
    {
      path: "/party/:id",
      name: "party",
      component: () => import("./views/PartyRoomView.vue"),
      meta: { title: "Screening room", requiresAuth: true },
    },
    {
      path: "/:pathMatch(.*)*",
      name: "not-found",
      component: () => import("./views/NotFoundView.vue"),
      meta: { title: "Not found" },
    },
  ],
});

router.beforeEach((to) => {
  if (to.meta.requiresAuth && !api.isSignedIn) {
    return { name: "lounge", query: { next: to.fullPath, reason: "auth" } };
  }
});

router.afterEach((to) => {
  const base = "Virtual Cinema";
  const t = (to.meta.title as string | undefined) || "Watch Party";
  document.title = `${t} · ${base}`;
});

export default router;
