import { supabase } from "./supabase-config.js";

const $ = (selector, root = document) => root.querySelector(selector);
const redirectTo = () => window.location.origin + "/index.html";

// Show or hide password fields without submitting the form.
document.querySelectorAll("[data-toggle-password]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.getElementById(button.dataset.togglePassword);
    if (!input) return;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.textContent = show ? "Hide" : "Show";
    button.setAttribute("aria-pressed", String(show));
  });
});

function showMessage(form, message, kind = "info") {
  const target = $("[data-form-message]", form);
  if (!target) return;
  target.textContent = message;
  target.dataset.kind = kind;
}

function setBusy(form, busy, label) {
  const button = $('button[type="submit"]', form);
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = label || "Please wait…";
  } else {
    button.disabled = false;
    button.textContent = button.dataset.originalText || button.textContent;
  }
}

function showOtp(form, selector, visible) {
  const group = $(selector, form);
  const input = group?.querySelector("input");
  if (group) group.hidden = !visible;
  if (input) {
    input.required = visible;
    if (!visible) input.value = "";
  }
}

function authError(error) {
  const message = error?.message || "Something went wrong. Please try again.";
  if (/invalid login credentials/i.test(message)) return "Email or password is incorrect.";
  if (/already registered|already exists/i.test(message)) return "This email already has an account. Please log in instead.";
  if (/rate limit|too many requests/i.test(message)) return "Too many attempts. Please wait a little before requesting another code.";
  if (/email not confirmed/i.test(message)) return "Please verify your email using the code sent to your inbox.";
  return message;
}

const registerForm = $("#register-form");
if (registerForm) {
  const accountType = $("#register-account-type", registerForm);
  const passwordGroup = $("#register-password-field", registerForm);
  const confirmGroup = $("#register-confirm-password-field", registerForm);
  const password = $("#register-password", registerForm);
  const confirmPassword = $("#register-confirm-password", registerForm);
  const otpGroup = $("#register-otp-field", registerForm);
  let waitingForOtp = false;
  let pendingOtpType = "signup";

  function updateRegisterFields() {
    const isHost = accountType?.value === "host";
    if (passwordGroup) passwordGroup.hidden = isHost || waitingForOtp;
    if (confirmGroup) confirmGroup.hidden = isHost || waitingForOtp;
    if (password) password.required = !isHost && !waitingForOtp;
    if (confirmPassword) confirmPassword.required = !isHost && !waitingForOtp;
    showOtp(registerForm, "#register-otp-field", waitingForOtp);
    if (waitingForOtp && otpGroup) otpGroup.hidden = false;
  }

  accountType?.addEventListener("change", () => {
    waitingForOtp = false;
    updateRegisterFields();
    showMessage(registerForm, "");
  });
  updateRegisterFields();

  registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = new FormData(registerForm);
    const email = String(values.get("email") || "").trim().toLowerCase();
    const type = String(values.get("account_type") || "guest");
    setBusy(registerForm, true);

    try {
      if (!values.get("accept_terms")) throw new Error("Please read and accept the Terms and Regulations before creating your account.");
      if (waitingForOtp) {
        const token = String(values.get("otp") || "").trim();
        const { error } = await supabase.auth.verifyOtp({
          email, token, type: pendingOtpType
        });
        if (error) throw error;
        showMessage(registerForm, "Your email is verified. Your account is ready!", "success");
        window.location.assign("index.html");
        return;
      }

      const metadata = {
        first_name: String(values.get("first_name") || "").trim(),
        last_name: String(values.get("last_name") || "").trim(),
        phone: String(values.get("phone") || "").trim(),
        account_type: type,
        terms_accepted_at: new Date().toISOString()
      };

      if (type === "host") {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: true, data: metadata, emailRedirectTo: redirectTo() }
        });
        if (error) throw error;
        pendingOtpType = "email";
      } else {
        const pass = String(values.get("password") || "");
        const confirm = String(values.get("confirm_password") || "");
        if (pass.length < 8) throw new Error("Use a password with at least 8 characters.");
        if (pass !== confirm) throw new Error("Your passwords do not match.");
        const { error } = await supabase.auth.signUp({
          email,
          password: pass,
          options: { data: metadata, emailRedirectTo: redirectTo() }
        });
        if (error) throw error;
        // Guest registration uses email and password without an OTP.
        waitingForOtp = false;
        updateRegisterFields();
        showMessage(registerForm, "Your guest account has been created. You can now log in with your email and password.", "success");
        window.location.assign("login.html");
        return;
      }

      waitingForOtp = true;
      updateRegisterFields();
      showMessage(registerForm, "We sent a 6-digit verification code to " + email + ". Check your inbox and spam folder, then enter the code here.", "success");
      $("#register-otp", registerForm)?.focus();
    } catch (error) {
      showMessage(registerForm, authError(error), "error");
    } finally {
      setBusy(registerForm, false);
    }
  });
}

const loginForm = $("#login-form");
if (loginForm) {
  const accountType = $("#login-account-type", loginForm);
  const passwordGroup = $("#login-password-field", loginForm);
  const password = $("#login-password", loginForm);
  let waitingForOtp = false;

  function updateLoginFields() {
    const host = accountType?.value === "host";
    if (passwordGroup) passwordGroup.hidden = host || waitingForOtp;
    if (password) password.required = !host && !waitingForOtp;
    showOtp(loginForm, "#login-otp-field", waitingForOtp);
  }

  accountType?.addEventListener("change", () => {
    waitingForOtp = false;
    updateLoginFields();
    showMessage(loginForm, "");
  });
  updateLoginFields();

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = new FormData(loginForm);
    const email = String(values.get("email") || "").trim().toLowerCase();
    const host = String(values.get("account_type") || "guest") === "host";
    const remember = $("#remember-me", loginForm)?.checked === true;
    localStorage.setItem("staybnb_remember_me", remember ? "true" : "false");
    setBusy(loginForm, true);

    try {
      if (waitingForOtp) {
        const token = String(values.get("otp") || "").trim();
        const { error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
        if (error) throw error;
        showMessage(loginForm, "You are now signed in.", "success");
        window.location.assign(new URLSearchParams(window.location.search).get("next") || "index.html");
        return;
      }

      if (host) {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false, emailRedirectTo: redirectTo() }
        });
        if (error) throw error;
        waitingForOtp = true;
        updateLoginFields();
        showMessage(loginForm, "We sent a 6-digit sign-in code to " + email + ". Enter it here to continue.", "success");
        $("#login-otp", loginForm)?.focus();
      } else {
        const pass = String(values.get("password") || "");
        const { error } = await supabase.auth.signInWithPassword({ email, password: pass });
        if (error) throw error;
        showMessage(loginForm, "You are now signed in.", "success");
        window.location.assign(new URLSearchParams(window.location.search).get("next") || "index.html");
        return;
      }
    } catch (error) {
      showMessage(loginForm, authError(error), "error");
    } finally {
      setBusy(loginForm, false);
    }
  });
}

document.querySelectorAll("[data-home-sign-out]").forEach((button) => {
  button.addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) {
      const status = $("[data-home-shortcuts-status]");
      if (status) { status.hidden = false; status.textContent = authError(error); }
      return;
    }
    window.location.assign("index.html");
  });
});

const homeGuestActions = $("[data-home-guest-actions]");
const homeShortcuts = $("[data-home-shortcuts]");
const homeStatus = $("[data-home-shortcuts-status]");
if (homeGuestActions || homeShortcuts) {
  supabase.auth.getSession().then(({ data, error }) => {
    if (error) return;
    const user = data.session?.user;
    if (user) {
      if (homeGuestActions) homeGuestActions.hidden = true;
      if (homeShortcuts) homeShortcuts.hidden = false;
      const role = user.user_metadata?.account_type;
      const hostLink = $("[data-host-shortcut]");
      const calendarLink = $("[data-host-calendar-shortcut]");
      if (hostLink) hostLink.hidden = role !== "host";
      if (calendarLink) calendarLink.hidden = role !== "host";
      if (homeStatus) {
        homeStatus.hidden = false;
        homeStatus.textContent = "Signed in as " + (user.email || "member");
      }
    }
  });
}

supabase.auth.onAuthStateChange((_event, session) => {
  if (!session && homeGuestActions) homeGuestActions.hidden = false;
});



// Guest inquiry form: preserve the current session and save the request securely.
const inquiryForm = $("#inquiry-form");
if (inquiryForm) {
  const params = new URLSearchParams(window.location.search);
  const listingId = params.get("id");
  const loginNotice = $("[data-inquiry-login]");
  const accountStatus = $("[data-inquiry-account]");
  const propertySummary = $("[data-inquiry-property]");
  const checkIn = $("#inquiry-check-in", inquiryForm);
  const checkOut = $("#inquiry-check-out", inquiryForm);
  const today = new Date();
  const localToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const dateString = (date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  };
  checkIn.min = dateString(localToday);
  checkOut.min = dateString(localToday);
  [checkIn, checkOut].forEach((field) => {
    field.addEventListener("click", () => {
      if (typeof field.showPicker === "function") {
        try { field.showPicker(); } catch (_) { field.focus(); }
      }
    });
  });

  if (params.get("check_in")) checkIn.value = params.get("check_in");
  if (params.get("check_out")) checkOut.value = params.get("check_out");
  if (params.get("guests")) $("#inquiry-guests", inquiryForm).value = params.get("guests");

  function updateCheckoutMinimum() {
    const minimum = checkIn.value ? new Date(checkIn.value + "T00:00:00") : localToday;
    if (checkIn.value) minimum.setDate(minimum.getDate() + 1);
    checkOut.min = dateString(minimum);
    if (checkOut.value && checkOut.value <= checkIn.value) checkOut.value = "";
  }
  checkIn.addEventListener("change", updateCheckoutMinimum);
  updateCheckoutMinimum();

  let signedInUser = null;
  async function initializeInquiry() {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      signedInUser = data.session?.user || null;
      if (!signedInUser) {
        if (loginNotice) {
          loginNotice.hidden = false;
          const next = "inquiry.html" + window.location.search;
          loginNotice.querySelector("[data-inquiry-login-link]")?.setAttribute("href", "login.html?next=" + encodeURIComponent(next));
        }
        inquiryForm.querySelector('button[type="submit"]').disabled = true;
        return;
      }

      let { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("first_name,last_name,phone,account_type,account_status")
        .eq("id", signedInUser.id)
        .maybeSingle();
      if (profileError) throw new Error("Your login is active, but your guest profile could not be loaded: " + profileError.message);
      if (!profile) {
        const metadata = signedInUser.user_metadata || {};
        const newProfile = {
          id: signedInUser.id,
          first_name: String(metadata.first_name || ""),
          last_name: String(metadata.last_name || ""),
          phone: String(metadata.phone || ""),
          account_type: metadata.account_type === "host" ? "host" : "guest"
        };
        const { error: createProfileError } = await supabase.from("profiles").insert(newProfile);
        if (createProfileError) throw new Error("Your login is active, but we could not prepare your guest profile: " + createProfileError.message);
        profile = { ...newProfile, account_status: "active" };
      }
      if (profile.account_type !== "guest" || profile.account_status !== "active") {
        throw new Error("You are still signed in, but this inquiry form is for active guest accounts. Please use a guest account.");
      }

      const displayName = [profile.first_name, profile.last_name].filter(Boolean).join(" ") || signedInUser.email || "Guest";
      if (accountStatus) {
        accountStatus.hidden = false;
        accountStatus.textContent = "Signed in as " + displayName;
      }
      const authActions = $("[data-inquiry-auth-actions]");
      const signedInLabel = $("[data-inquiry-signed-in]");
      if (authActions) authActions.hidden = true;
      if (signedInLabel) {
        signedInLabel.hidden = false;
        signedInLabel.textContent = "Welcome, " + displayName;
      }
      const nameInput = $("#inquiry-name", inquiryForm);
      const emailInput = $("#inquiry-email", inquiryForm);
      const phoneInput = $("#inquiry-phone", inquiryForm);
      if (nameInput) nameInput.value = displayName;
      if (emailInput) emailInput.value = signedInUser.email || "";
      if (phoneInput) phoneInput.value = profile.phone || "";

      if (listingId) {
        const { data: listing, error: listingError } = await supabase
          .from("listings")
          .select("id,title,property_type,city,county")
          .eq("id", listingId)
          .eq("status", "published")
          .maybeSingle();
        if (listingError) throw listingError;
        if (!listing) throw new Error("This property is no longer available. Please choose another published property.");
        if (propertySummary) {
          propertySummary.hidden = false;
          propertySummary.textContent = listing.title + " · " + [listing.city, listing.county].filter(Boolean).join(", ");
        }
        const propertyType = $("#inquiry-property-type", inquiryForm);
        if (propertyType && [...propertyType.options].some((option) => option.value === listing.property_type)) {
          propertyType.value = listing.property_type;
        }
      } else {
        throw new Error("Please open an inquiry from a published property page.");
      }
    } catch (error) {
      showMessage(inquiryForm, authError(error), "error");
      inquiryForm.querySelector('button[type="submit"]').disabled = true;
    }
  }

  initializeInquiry();

  inquiryForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setBusy(inquiryForm, true, "Sending inquiry…");
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      signedInUser = sessionData.session?.user || null;
      if (!signedInUser) {
        const next = "inquiry.html" + window.location.search;
        window.location.assign("login.html?next=" + encodeURIComponent(next));
        return;
      }
      if (!listingId) throw new Error("Please choose a published property first.");
      if (!checkIn.value || !checkOut.value || checkOut.value <= checkIn.value) {
        throw new Error("Choose a valid check-in and check-out date. Check-out must be after check-in.");
      }

      const values = new FormData(inquiryForm);
      const rooms = Number(values.get("rooms_needed"));
      const guests = Number(values.get("guest_count"));
      if (!Number.isInteger(rooms) || rooms < 1 || rooms > 30) throw new Error("Choose between 1 and 30 rooms.");
      if (!Number.isInteger(guests) || guests < 1 || guests > 100) throw new Error("Choose a valid number of guests.");

      const { error } = await supabase.from("inquiries").insert({
        listing_id: listingId,
        guest_id: signedInUser.id,
        guest_name: String(values.get("guest_name") || "").trim(),
        guest_email: signedInUser.email,
        guest_phone: String(values.get("guest_phone") || "").trim(),
        property_type: String(values.get("property_type") || ""),
        rooms_needed: rooms,
        guest_count: guests,
        check_in: checkIn.value,
        check_out: checkOut.value,
        message: String(values.get("message") || "").trim()
      });
      if (error) throw error;
      showMessage(inquiryForm, "Your inquiry has been sent to the host. Your account is still signed in.", "success");
      inquiryForm.querySelector('button[type="submit"]').disabled = true;
    } catch (error) {
      showMessage(inquiryForm, authError(error), "error");
    } finally {
      setBusy(inquiryForm, false);
    }
  });
}

// Password reset request form.
const forgotPasswordForm = $("#forgot-password-form");
if (forgotPasswordForm) {
  forgotPasswordForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = String(new FormData(forgotPasswordForm).get("email") || "").trim().toLowerCase();
    setBusy(forgotPasswordForm, true, "Sending reset email…");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + "/reset-password.html"
      });
      if (error) throw error;
      showMessage(forgotPasswordForm, "If an account exists for that email, a password-reset link has been sent. Check your inbox and spam folder.", "success");
    } catch (error) {
      showMessage(forgotPasswordForm, authError(error), "error");
    } finally {
      setBusy(forgotPasswordForm, false);
    }
  });
}

const resetPasswordForm = $("#reset-password-form");
if (resetPasswordForm) {
  resetPasswordForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = new FormData(resetPasswordForm);
    const password = String(values.get("password") || "");
    const confirm = String(values.get("confirm_password") || "");
    setBusy(resetPasswordForm, true, "Updating password…");
    try {
      if (password.length < 8) throw new Error("Use a password with at least 8 characters.");
      if (password !== confirm) throw new Error("Your passwords do not match.");
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      showMessage(resetPasswordForm, "Your password has been changed. You can now log in.", "success");
      window.setTimeout(() => window.location.assign("login.html"), 1200);
    } catch (error) {
      showMessage(resetPasswordForm, authError(error), "error");
    } finally {
      setBusy(resetPasswordForm, false);
    }
  });
}
