import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const SUPABASE_URL = "https://tdfgzvjifstvzmbjzsef.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_qlO5ZYQqlZalkXpS-hMJtg_Q_J3pSMt";

const authStorage = {
  getItem(key) {
    const store = localStorage.getItem("staybnb_remember_me") === "true" ? localStorage : sessionStorage;
    return store.getItem(key);
  },
  setItem(key, value) {
    const store = localStorage.getItem("staybnb_remember_me") === "true" ? localStorage : sessionStorage;
    store.setItem(key, value);
  },
  removeItem(key) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    storage: authStorage
  }
});
