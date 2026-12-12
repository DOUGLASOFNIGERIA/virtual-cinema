"""Transactional email.

Uses Django's SMTP backend with a Gmail App Password when configured; falls
back to a console backend in development so the flow is testable without a
real mailbox.

All templates are inline and dark-mode first, matching the product surface.
Clients that strip HTML get the plaintext alternative.
"""

from __future__ import annotations

import logging

from django.conf import settings
from django.core.mail import EmailMultiAlternatives

logger = logging.getLogger(__name__)

BRAND_INK = "#07060D"
BRAND_CARD = "#12101C"
BRAND_GOLD = "#F5C76B"
BRAND_VIOLET = "#8B5CF6"
BRAND_CREAM = "#F5F1E8"
BRAND_MUTED = "#9A93AD"


def _shell(*, preheader: str, heading: str, body_html: str) -> str:
    return f"""\
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{heading}</title>
</head>
<body style="margin:0;padding:0;background:{BRAND_INK};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="background:{BRAND_INK};padding:32px 16px;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
           style="max-width:520px;background:{BRAND_CARD};border:1px solid #262238;border-radius:20px;overflow:hidden;font-family:'Segoe UI',Helvetica,Arial,sans-serif;">
      <tr>
        <td style="padding:28px 32px 8px 32px;">
          <div style="font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:{BRAND_GOLD};font-weight:700;">
            Virtual Cinema
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding:0 32px 8px 32px;">
          <h1 style="margin:8px 0 0 0;font-size:26px;line-height:1.25;color:{BRAND_CREAM};font-weight:700;">
            {heading}
          </h1>
        </td>
      </tr>
      <tr>
        <td style="padding:12px 32px 32px 32px;color:{BRAND_MUTED};font-size:15px;line-height:1.65;">
          {body_html}
        </td>
      </tr>
      <tr>
        <td style="padding:18px 32px;border-top:1px solid #262238;color:#6B6480;font-size:12px;line-height:1.6;">
          You are receiving this because someone used this address at Virtual Cinema.
          If that was not you, ignore this email — nothing will happen.
        </td>
      </tr>
    </table>
  </td></tr>
</table>
</body>
</html>"""


def _code_block(code: str) -> str:
    return f"""\
<div style="margin:24px 0;padding:20px;border-radius:14px;background:#1B1830;border:1px solid #332C4D;text-align:center;">
  <div style="font-family:'Courier New',monospace;font-size:34px;letter-spacing:.32em;color:{BRAND_GOLD};font-weight:700;margin-left:.32em;">
    {code}
  </div>
  <div style="margin-top:8px;font-size:12px;color:{BRAND_MUTED};">expires in 15 minutes</div>
</div>"""


def _button(label: str, href: str) -> str:
    return f"""\
<div style="margin:26px 0;">
  <a href="{href}" style="display:inline-block;padding:14px 26px;border-radius:999px;background:{BRAND_VIOLET};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;">
    {label}
  </a>
</div>"""


def _send(subject: str, text: str, html: str, to_email: str) -> None:
    message = EmailMultiAlternatives(
        subject=subject,
        body=text,
        from_email=settings.DEFAULT_FROM_EMAIL,
        to=[to_email],
    )
    message.attach_alternative(html, "text/html")
    # Failures must not break signup: the code is still valid and resendable.
    try:
        message.send(fail_silently=False)
        logger.info("email sent subject=%r to=%s", subject, _mask(to_email))
    except Exception as exc:  # noqa: BLE001
        logger.error("email send failed subject=%r to=%s err=%s", subject, _mask(to_email), exc)


def _mask(email: str) -> str:
    local, _, domain = email.partition("@")
    if len(local) <= 2:
        return f"{local[0]}***@{domain}"
    return f"{local[:2]}***@{domain}"


def send_verification_code(*, to_email: str, display_name: str, code: str) -> None:
    subject = f"{code} is your Virtual Cinema code"
    html = _shell(
        preheader=f"Your verification code is {code}",
        heading=f"Welcome in, {display_name}.",
        body_html=f"""
            <p style="margin:0;">Use this code to confirm it is really you. Then the lights go down.</p>
            {_code_block(code)}
            <p style="margin:0;">Enter it on the verification screen to finish setting up your seat.</p>
        """,
    )
    text = (
        f"Welcome to Virtual Cinema, {display_name}.\n\n"
        f"Your verification code is {code}. It expires in 15 minutes.\n\n"
        "If you did not create this account, ignore this email."
    )
    _send(subject, text, html, to_email)


def send_welcome(*, to_email: str, display_name: str) -> None:
    subject = "Your seat is saved"
    html = _shell(
        preheader="Your Virtual Cinema account is ready.",
        heading=f"Your seat is saved, {display_name}.",
        body_html=f"""
            <p style="margin:0;">Your email is confirmed. Pick a film, open a party, and
            invite the people you want beside you.</p>
            {_button("Find something to watch", settings.FRONTEND_URL + "/movies")}
            <p style="margin:0;font-size:13px;">Golden popcorn, drinks, flowers and rings can be
            sent to anyone in your party while the film runs.</p>
        """,
    )
    text = (
        f"Your Virtual Cinema account is ready, {display_name}.\n\n"
        f"Start here: {settings.FRONTEND_URL}/movies"
    )
    _send(subject, text, html, to_email)


def send_password_reset_code(*, to_email: str, display_name: str, code: str) -> None:
    subject = f"{code} is your Virtual Cinema reset code"
    html = _shell(
        preheader=f"Your password reset code is {code}",
        heading="Reset your password",
        body_html=f"""
            <p style="margin:0;">Enter this code to choose a new password.</p>
            {_code_block(code)}
            <p style="margin:0;font-size:13px;">If you did not ask for this, your password has not
            changed and you can ignore this email.</p>
        """,
    )
    text = (
        f"Your Virtual Cinema password reset code is {code}. "
        "It expires in 15 minutes.\n\nIf you did not ask for this, ignore this email."
    )
    _send(subject, text, html, to_email)


def send_party_invite(
    *, to_email: str, inviter_name: str, party_title: str, invite_url: str
) -> None:
    subject = f"{inviter_name} saved you a seat"
    html = _shell(
        preheader=f"{inviter_name} invited you to {party_title}",
        heading=f"{inviter_name} saved you a seat.",
        body_html=f"""
            <p style="margin:0;">You are invited to <strong style="color:{BRAND_CREAM};">{party_title}</strong>.
            Bring nothing but yourself.</p>
            {_button("Take your seat", invite_url)}
            <p style="margin:0;font-size:13px;">This invitation expires in 7 days.</p>
        """,
    )
    text = f"{inviter_name} invited you to {party_title}.\n\nTake your seat: {invite_url}"
    _send(subject, text, html, to_email)
