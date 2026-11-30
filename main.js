import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabase-config.js';
import { initializeTranslations, translate } from './i18n.js';

const SUPABASE_CLIENT_VERSION = 'https://esm.sh/@supabase/supabase-js@2';
const PAGE_SIZE = 24;
const FALLBACK_IMAGE = 'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?w=600';

let supabase = null;
let supabaseInitializationError = null;
let currentPage = 0;
let selectedFilter = 'all';
let searchCriteria = {
  destination: '',
  checkIn: '',
  checkOut: '',
  guests: 2,
  filterByGuests: false,
  pricingProfile: 'non_resident'
};

function showMessage(form, message, isError) {
  const output = form.querySelector('[data-form-message]');
  if (!output) return;

  output.textContent = translate(message);
  output.classList.toggle('is-error', Boolean(isError));
  output.classList.toggle('is-success', Boolean(message) && !isError);
}

function getErrorMessage(error) {
  return error && error.message ? error.message : 'Something went wrong. Please try again.';
}

function withBusyButton(form, callback) {
  return async function (event) {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const originalText = button ? button.textContent : '';
    const busyText = translate('Please wait...');

    if (button) {
      button.disabled = true;
      button.textContent = busyText;
    }

    try {
      await callback(event);
    } catch (error) {
      console.error('Stay BNB form submission failed:', error);
      showMessage(form, getErrorMessage(error), true);
    } finally {
      if (button) {
        button.disabled = false;
        if (button.textContent === busyText) button.textContent = originalText;
      }
    }
  };
}

function requireSupabase(form) {
  if (supabase) return true;
  showMessage(
    form,
    supabaseInitializationError
      ? 'Supabase could not be initialized. Check your internet connection and reload the page.'
      : 'Supabase is not configured. Add your project URL and publishable anon key in js/supabase-config.js.',
    true
  );
  return false;
}

async function getAccountType(userId) {
  const { data, error } = await supabase
    .from('profiles')
    .select('account_type')
    .eq('id', userId)
    .single();

  if (error) throw error;
  return data.account_type;
}

function setPasswordVisibility(form, roleSelect, passwordField, otpField, registerMode, confirmPasswordField) {
  const isHost = roleSelect.value === 'host';
  passwordField.hidden = isHost;
  const password = passwordField.querySelector('input');
  password.required = !isHost;

  if (confirmPasswordField) {
    confirmPasswordField.hidden = isHost;
    confirmPasswordField.querySelector('input').required = !isHost;
  }

  if (!registerMode) {
    otpField.hidden = !isHost || form.dataset.step !== 'verify';
  }
}

function setupRegisterForm() {
  const form = document.querySelector('#register-form');
  if (!form) return;

  const roleSelect = form.querySelector('#register-account-type');
  const passwordField = form.querySelector('#register-password-field');
  const confirmPasswordField = form.querySelector('#register-confirm-password-field');
  const otpField = form.querySelector('#register-otp-field');

  roleSelect.addEventListener('change', function () {
    form.dataset.step = '';
    otpField.hidden = true;
    otpField.querySelector('input').required = false;
    otpField.querySelector('input').value = '';
    if (roleSelect.value === 'host') {
      passwordField.querySelector('input').value = '';
      confirmPasswordField.querySelector('input').value = '';
    }
    form.querySelector('button[type="submit"]').textContent = translate('Create Account');
    setPasswordVisibility(form, roleSelect, passwordField, otpField, true, confirmPasswordField);
    showMessage(form, '', false);
  });
  setPasswordVisibility(form, roleSelect, passwordField, otpField, true, confirmPasswordField);

  form.addEventListener('submit', withBusyButton(form, async function () {
    const fields = new FormData(form);
    const email = String(fields.get('email')).trim().toLowerCase();
    const accountType = roleSelect.value;
    if (accountType === 'guest' && fields.get('password') !== fields.get('confirm_password')) {
      showMessage(form, 'Your passwords do not match.', true);
      return;
    }
    if (!requireSupabase(form)) return;

    const metadata = {
      first_name: String(fields.get('first_name')).trim(),
      last_name: String(fields.get('last_name')).trim(),
      phone: String(fields.get('phone') || '').trim(),
      account_type: accountType
    };

    if (accountType === 'host' && form.dataset.step !== 'verify') {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: true, data: metadata }
      });
      if (error) throw error;

      form.dataset.pendingEmail = email;
      form.dataset.step = 'verify';
      otpField.hidden = false;
      otpField.querySelector('input').required = true;
      form.querySelector('button[type="submit"]').textContent = translate('Verify Email Code');
      showMessage(form, 'We sent a 6-digit code to your email. Enter it here to finish creating your host account.', false);
      return;
    }

    if (accountType === 'host') {
      const token = String(fields.get('otp')).trim();
      const { data, error } = await supabase.auth.verifyOtp({
        email: form.dataset.pendingEmail,
        token,
        type: 'email'
      });
      if (error) throw error;

      const role = await getAccountType(data.user.id);
      if (role !== 'host') {
        await supabase.auth.signOut();
        throw new Error('This account is not registered as a host.');
      }
      window.location.assign('list-property.html');
      return;
    }

    const { data, error } = await supabase.auth.signUp({
      email,
      password: String(fields.get('password')),
      options: { data: metadata }
    });
    if (error) throw error;

    form.querySelector('#register-password').value = '';
    form.querySelector('#register-confirm-password').value = '';
    if (data.session) {
      window.location.assign('index.html');
      return;
    }
    showMessage(form, 'Account created. Check your email to confirm your address, then sign in.', false);
  }));
}

function setupLoginForm() {
  const form = document.querySelector('#login-form');
  if (!form) return;

  const roleSelect = form.querySelector('#login-account-type');
  const passwordField = form.querySelector('#login-password-field');
  const otpField = form.querySelector('#login-otp-field');

  roleSelect.addEventListener('change', function () {
    form.dataset.step = '';
    otpField.hidden = true;
    otpField.querySelector('input').required = false;
    setPasswordVisibility(form, roleSelect, passwordField, otpField, false);
    form.querySelector('button[type="submit"]').textContent = roleSelect.value === 'host'
      ? translate('Send Host Email Code')
      : translate('Log In');
    showMessage(form, '', false);
  });
  setPasswordVisibility(form, roleSelect, passwordField, otpField, false);

  form.addEventListener('submit', withBusyButton(form, async function () {
    if (!requireSupabase(form)) return;

    const email = String(new FormData(form).get('email')).trim().toLowerCase();
    if (roleSelect.value === 'host') {
      if (form.dataset.step !== 'verify') {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false }
        });
        if (error) {
          showMessage(form, 'We could not send a code. Check the email and try again.', true);
          return;
        }

        form.dataset.pendingEmail = email;
        form.dataset.step = 'verify';
        otpField.hidden = false;
        otpField.querySelector('input').required = true;
        form.querySelector('button[type="submit"]').textContent = translate('Verify Host Code');
        showMessage(form, 'A sign-in code has been sent to your email.', false);
        return;
      }

      const token = String(new FormData(form).get('otp')).trim();
      const { data, error } = await supabase.auth.verifyOtp({
        email: form.dataset.pendingEmail,
        token,
        type: 'email'
      });
      if (error) throw error;

      const role = await getAccountType(data.user.id);
      if (role !== 'host') {
        await supabase.auth.signOut();
        throw new Error('This email is not registered as a host. Choose Guest sign-in or create a host account.');
      }
      window.location.assign('list-property.html');
      return;
    }

    const password = String(new FormData(form).get('password'));
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;

    const role = await getAccountType(data.user.id);
    if (role !== 'guest') {
      await supabase.auth.signOut();
      throw new Error('This is a host account. Select Host (email code) to sign in.');
    }
    window.location.assign('index.html');
  }));
}

async function setupHomeShortcuts() {
  const guestActions = document.querySelector('[data-home-guest-actions]');
  const shortcuts = document.querySelector('[data-home-shortcuts]');
  if (!supabase || !guestActions || !shortcuts) return;

  const status = document.querySelector('[data-home-shortcuts-status]');
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) return;

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('account_type,first_name')
      .eq('id', sessionData.session.user.id)
      .single();
    if (profileError) throw profileError;

    guestActions.hidden = true;
    shortcuts.hidden = false;
    shortcuts.querySelector('[data-home-shortcuts-label]').textContent = profile.account_type === 'host'
      ? translate('Host shortcuts')
      : `${translate('Welcome')}${profile.first_name ? `, ${profile.first_name}` : ''}`;
    shortcuts.querySelectorAll('[data-host-shortcut], [data-host-calendar-shortcut]').forEach(function (link) {
      link.hidden = profile.account_type !== 'host';
    });

    shortcuts.querySelector('[data-home-sign-out]').addEventListener('click', async function () {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('Could not sign out:', error);
        status.hidden = false;
        status.textContent = translate('Could not sign out. Please try again.');
        return;
      }
      window.location.assign('index.html');
    });
  } catch (error) {
    console.error('Could not load home-page account shortcuts:', error);
    status.hidden = false;
    status.textContent = translate('Your shortcuts could not be loaded. Refresh the page to try again.');
  }
}

function safeImageUrl(value) {
  if (!value) return FALLBACK_IMAGE;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : FALLBACK_IMAGE;
  } catch (error) {
    return FALLBACK_IMAGE;
  }
}

function isValidImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch (error) {
    return false;
  }
}

function createPropertyCard(listing) {
  const card = document.createElement('a');
  card.className = 'property-card';
  const params = new URLSearchParams({ id: listing.id });
  if (searchCriteria.checkIn) params.set('check_in', searchCriteria.checkIn);
  if (searchCriteria.checkOut) params.set('check_out', searchCriteria.checkOut);
  if (searchCriteria.filterByGuests) params.set('guests', String(searchCriteria.guests));
  params.set('pricing_profile', searchCriteria.pricingProfile);
  card.href = `property-detail.html?${params.toString()}`;

  const imageWrap = document.createElement('div');
  imageWrap.className = 'image-wrap';
  const image = document.createElement('img');
  image.src = safeImageUrl(listing.cover_image_url);
  image.alt = listing.title;
  image.loading = 'lazy';
  imageWrap.append(image);
  if (listing.is_verified) {
    const badge = document.createElement('span');
    badge.className = 'badge verified-badge';
    badge.textContent = translate('Verified');
    imageWrap.append(badge);
  }
  if (listing.instant_book) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = translate('Instant Book');
    imageWrap.append(badge);
  }

  const content = document.createElement('div');
  content.className = 'content';
  const location = document.createElement('p');
  location.className = 'location';
  location.textContent = [listing.neighborhood, listing.city, listing.county].filter(Boolean).join(', ');

  const title = document.createElement('h3');
  title.textContent = listing.title;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const price = document.createElement('p');
  price.className = 'price';
  price.append(document.createTextNode(`KES ${Number(listing.price_per_night_kes).toLocaleString('en-KE')} `));
  const perNight = document.createElement('span');
  perNight.textContent = translate('/ night');
  price.append(perNight);

  const rating = document.createElement('p');
  rating.className = 'rating';
  rating.textContent = `${listing.bedrooms === 0 ? translate('Studio') : `${listing.bedrooms} ${translate('bed')}`} · ${listing.max_guests} ${translate('guests')}`;
  meta.append(price, rating);
  content.append(location, title, meta);
  card.append(imageWrap, content);
  return card;
}

function filterQuery(query) {
  let filteredQuery = query;
  const destination = searchCriteria.destination.replace(/[%_*]/g, '').trim();
  if (destination) filteredQuery = filteredQuery.ilike('city', `%${destination}%`);
  if (searchCriteria.filterByGuests) filteredQuery = filteredQuery.gte('max_guests', searchCriteria.guests);

  if (selectedFilter.startsWith('city:')) {
    const city = selectedFilter.slice('city:'.length).replace(/[%_*]/g, '').trim();
    return filteredQuery.ilike('city', `%${city}%`);
  }
  if (selectedFilter.startsWith('type:')) {
    return filteredQuery.eq('property_type', selectedFilter.slice('type:'.length));
  }

  switch (selectedFilter) {
    case 'verified':
      return filteredQuery.eq('is_verified', true);
    case 'instant':
      return filteredQuery.eq('instant_book', true);
    case 'price:10000':
      return filteredQuery.lte('price_per_night_kes', 10000);
    default:
      return filteredQuery;
  }
}

function setupStaySearch() {
  const params = new URLSearchParams(window.location.search);
  const parsedGuests = Number(params.get('guests'));
  searchCriteria = {
    destination: (params.get('destination') || '').trim().slice(0, 100),
    checkIn: params.get('check_in') || '',
    checkOut: params.get('check_out') || '',
    guests: Number.isInteger(parsedGuests) && parsedGuests >= 1 && parsedGuests <= 100 ? parsedGuests : 2,
    filterByGuests: params.has('guests') && Number.isInteger(parsedGuests) && parsedGuests >= 1 && parsedGuests <= 100,
    pricingProfile: params.get('pricing_profile') === 'resident' ? 'resident' : 'non_resident'
  };

  const form = document.querySelector('[data-stay-search]');
  if (!form) return;

  const destination = form.querySelector('[name="destination"]');
  const checkIn = form.querySelector('[name="check_in"]');
  const checkOut = form.querySelector('[name="check_out"]');
  const guests = form.querySelector('[name="guests"]');
  const output = form.querySelector('[data-search-form-message]');
  destination.value = searchCriteria.destination;
  checkIn.value = searchCriteria.checkIn;
  checkOut.value = searchCriteria.checkOut;
  guests.value = String(searchCriteria.guests);
  const profile = form.querySelector(`[name="pricing_profile"][value="${searchCriteria.pricingProfile}"]`);
  if (profile) profile.checked = true;

  const today = localDateString(new Date());
  checkIn.min = today;
  function updateCheckOutMinimum() {
    const earliestCheckOut = checkIn.value ? new Date(`${checkIn.value}T00:00:00`) : new Date();
    if (checkIn.value) earliestCheckOut.setDate(earliestCheckOut.getDate() + 1);
    checkOut.min = localDateString(earliestCheckOut);
    if (checkOut.value && checkOut.value <= checkIn.value) checkOut.value = '';
  }
  updateCheckOutMinimum();
  checkIn.addEventListener('change', updateCheckOutMinimum);
  form.addEventListener('submit', function (event) {
    if (checkIn.value && checkOut.value && checkOut.value <= checkIn.value) {
      event.preventDefault();
      if (output) output.textContent = translate('Check-out must be after check-in.');
      checkOut.focus();
      return;
    }
    if (output) output.textContent = '';
  });
}

function updatePagination(count) {
  const pagination = document.querySelector('[data-listing-pagination]');
  if (!pagination) return;

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  pagination.hidden = count <= PAGE_SIZE;
  const pageLabel = pagination.querySelector('[data-listing-page]');
  const previous = pagination.querySelector('[data-listing-previous]');
  const next = pagination.querySelector('[data-listing-next]');
  pageLabel.textContent = `${translate('Page')} ${currentPage + 1} ${translate('of')} ${totalPages}`;
  previous.disabled = currentPage === 0;
  next.disabled = currentPage + 1 >= totalPages;
}

async function loadListings(grid, featured) {
  if (!supabase) return;

  const countLabel = document.querySelector('#listing-count');
  const query = supabase
    .from('listings')
    .select('id,title,property_type,county,city,neighborhood,bedrooms,max_guests,price_per_night_kes,cover_image_url,instant_book,is_verified,created_at,status', { count: 'exact' })
    .eq('status', 'published')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  const request = featured ? query.limit(6) : filterQuery(query).range(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE - 1);
  let result;
  try {
    result = await request;
  } catch (error) {
    console.error('Could not load property listings:', error);
    grid.replaceChildren();
    if (countLabel) countLabel.textContent = 'Listings could not be loaded';
    const featuredMessage = document.querySelector('[data-featured-message]');
    if (featured && featuredMessage) featuredMessage.textContent = 'Featured listings could not be loaded.';
    const emptyMessage = document.querySelector('[data-listings-empty]');
    if (!featured && emptyMessage) {
      emptyMessage.hidden = false;
      emptyMessage.textContent = 'Listings could not be loaded. Please try again later.';
    }
    const pagination = document.querySelector('[data-listing-pagination]');
    if (pagination) pagination.hidden = true;
    return;
  }
  const { data, error, count } = result;
  if (error) {
    console.error('Could not load property listings:', error);
    grid.replaceChildren();
    if (countLabel) countLabel.textContent = 'Listings could not be loaded';
    const featuredMessage = document.querySelector('[data-featured-message]');
    if (featured && featuredMessage) featuredMessage.textContent = 'Featured listings could not be loaded.';
    const emptyMessage = document.querySelector('[data-listings-empty]');
    if (!featured && emptyMessage) {
      emptyMessage.hidden = false;
      emptyMessage.textContent = 'Listings could not be loaded. Please try again later.';
    }
    const pagination = document.querySelector('[data-listing-pagination]');
    if (pagination) pagination.hidden = true;
    return;
  }

  grid.replaceChildren(...data.map(createPropertyCard));
  const featuredMessage = document.querySelector('[data-featured-message]');
  if (featured && featuredMessage) {
    featuredMessage.textContent = data.length ? '' : 'No published stays yet. Check back soon.';
  }
  const emptyMessage = document.querySelector('[data-listings-empty]');
  if (!featured && emptyMessage) {
    emptyMessage.hidden = data.length > 0;
    emptyMessage.textContent = 'No published stays yet. Check back soon.';
  }
  if (!featured && countLabel) countLabel.textContent = `${count || 0} ${translate('stays found')}`;
  if (!featured) updatePagination(count || 0);
}

async function loadPropertyDetail() {
  const searchParams = new URLSearchParams(window.location.search);
  const listingId = searchParams.get('id');
  if (!listingId) return;
  if (!supabase) {
    showPropertyEmptyMessage(supabaseInitializationError
      ? 'Could not connect to Supabase. Check the connection and try again.'
      : 'Connect Supabase to view published listing details.');
    return;
  }

  let result;
  try {
    result = await supabase
      .from('listings')
      .select('id,title,property_type,county,city,neighborhood,description,bedrooms,bathrooms,max_guests,price_per_night_kes,cover_image_url,photo_urls,instant_book,is_verified')
      .eq('id', listingId)
      .eq('status', 'published')
      .single();
  } catch (error) {
    console.error('Could not load property details:', error);
    showPropertyEmptyMessage('This listing is unavailable.');
    return;
  }
  const { data: listing, error } = result;

  if (error) {
    console.error('Could not load property details:', error);
    showPropertyEmptyMessage('This listing is unavailable.');
    return;
  }

  document.querySelector('[data-property-empty]').hidden = true;
  document.querySelector('[data-property-detail]').hidden = false;
  document.title = `${listing.title} — Stay BNB`;
  document.querySelector('[data-property-title]').textContent = listing.title;
  const verifiedBadge = document.querySelector('[data-property-verified]');
  verifiedBadge.hidden = !listing.is_verified;
  verifiedBadge.textContent = translate('Verified');
  document.querySelector('[data-property-location]').textContent =
    [listing.neighborhood, listing.city, listing.county, listing.property_type].filter(Boolean).join(' · ');
  document.querySelector('[data-property-description]').textContent = listing.description;
  document.querySelector('[data-property-meta]').textContent =
    `${listing.bedrooms === 0 ? translate('Studio') : `${listing.bedrooms} ${translate('bedrooms')}`} · ${listing.bathrooms} ${translate('bathrooms')} · ${translate('Up to')} ${listing.max_guests} ${translate('guests')}${listing.instant_book ? ` · ${translate('Instant Book')}` : ''}`;

  const gallery = document.querySelector('[data-property-gallery]');
  const photoUrls = Array.isArray(listing.photo_urls) && listing.photo_urls.length
    ? listing.photo_urls
    : [listing.cover_image_url].filter(Boolean);
  gallery.replaceChildren(...photoUrls.map(function (photoUrl, index) {
    const image = document.createElement('img');
    image.src = safeImageUrl(photoUrl);
    image.alt = `${listing.title} - photo ${index + 1}`;
    image.loading = index === 0 ? 'eager' : 'lazy';
    image.style.cssText = 'width:100%;height:220px;object-fit:cover;border-radius:12px;';
    return image;
  }));
  gallery.style.display = 'grid';
  gallery.style.gridTemplateColumns = 'repeat(auto-fit, minmax(180px, 1fr))';
  gallery.style.gap = '12px';
  document.querySelector('[data-property-map]').textContent =
    [listing.neighborhood, listing.city, listing.county, 'Kenya'].filter(Boolean).join(', ');
  const guestSelect = document.querySelector('[data-property-guests]');
  const guestOptions = [];
  for (let guestCount = 1; guestCount <= listing.max_guests; guestCount += 1) {
    const option = document.createElement('option');
    option.value = String(guestCount);
    option.textContent = `${guestCount} ${translate(guestCount === 1 ? 'guest' : 'guests')}`;
    option.selected = guestCount === Math.min(2, listing.max_guests);
    guestOptions.push(option);
  }
  guestSelect.replaceChildren(...guestOptions);
  const requestedGuests = Number(searchParams.get('guests'));
  if (Number.isInteger(requestedGuests) && requestedGuests >= 1 && requestedGuests <= listing.max_guests) {
    guestSelect.value = String(requestedGuests);
  }
  const requestedCheckIn = searchParams.get('check_in');
  const requestedCheckOut = searchParams.get('check_out');
  if (requestedCheckIn) document.querySelector('#property-check-in').value = requestedCheckIn;
  if (requestedCheckOut) document.querySelector('#property-check-out').value = requestedCheckOut;

  const price = document.querySelector('[data-property-price]');
  price.replaceChildren(
    document.createTextNode(`KES ${Number(listing.price_per_night_kes).toLocaleString('en-KE')} `)
  );
  const perNight = document.createElement('span');
  perNight.textContent = '/ night';
  price.append(perNight);

  const bookingButton = document.querySelector('.booking-card .btn-primary');
  const inquiryButton = document.querySelector('.booking-card .btn-outline');
  if (bookingButton) bookingButton.onclick = function () {
    const params = new URLSearchParams({ id: listing.id });
    const checkIn = document.querySelector('#property-check-in').value;
    const checkOut = document.querySelector('#property-check-out').value;
    const guests = guestSelect.value;
    if (checkIn) params.set('check_in', checkIn);
    if (checkOut) params.set('check_out', checkOut);
    if (guests) params.set('guests', guests);
    if (searchParams.get('pricing_profile')) {
      params.set('pricing_profile', searchParams.get('pricing_profile'));
    }
    window.location.assign(`booking.html?${params.toString()}`);
  };
  if (inquiryButton) inquiryButton.onclick = function () {
    window.location.assign(`inquiry.html?id=${encodeURIComponent(listing.id)}`);
  };
}

function showPropertyEmptyMessage(message) {
  const emptyState = document.querySelector('[data-property-empty]');
  if (!emptyState) return;
  emptyState.hidden = false;
  emptyState.querySelector('[data-property-empty-message]').textContent = message;
  document.querySelector('[data-property-detail]').hidden = true;
}

function applyDemoFilter() {
  const grid = document.querySelector('[data-supabase-properties]');
  if (!grid) return;
  const cards = Array.from(grid.querySelectorAll('.property-card'));
  const filter = selectedFilter.toLowerCase();
  cards.forEach(function (card) {
    const text = card.textContent.toLowerCase();
    const matches = selectedFilter === 'all'
      || (filter.startsWith('city:') && text.includes(filter.slice('city:'.length)))
      || (filter.startsWith('type:') && text.includes(filter.slice('type:'.length)))
      || (filter === 'price:10000'
        ? Number((text.match(/kes\s*([\d,]+)/i) || [])[1]?.replace(/,/g, '')) < 10000
        : text.includes(filter) || (filter === 'type:apartment' && text.includes('apartment')));
    card.hidden = !matches;
  });
}

function setupPropertyGrids() {
  const grids = document.querySelectorAll('[data-supabase-properties], [data-featured-properties]');
  if (grids.length === 0) return;

  const chips = document.querySelectorAll('.filter-chip');
  const filterValues = new Set(Array.from(chips).map((chip) => chip.dataset.filterValue));
  const requestedFilter = new URLSearchParams(window.location.search).get('filter');
  selectedFilter = requestedFilter && filterValues.has(requestedFilter) ? requestedFilter : 'all';
  const hiddenFilter = document.querySelector('[data-search-filter]');
  if (hiddenFilter) hiddenFilter.value = selectedFilter;

  chips.forEach(function (chip) {
    chip.classList.toggle('active', chip.dataset.filterValue === selectedFilter);
    chip.addEventListener('click', function () {
      chips.forEach(function (item) { item.classList.remove('active'); });
      chip.classList.add('active');
      selectedFilter = chip.dataset.filterValue || 'all';
      if (hiddenFilter) hiddenFilter.value = selectedFilter;
      currentPage = 0;
      if (supabase) {
        const grid = document.querySelector('[data-supabase-properties]');
        if (grid) loadListings(grid, false);
      } else {
        applyDemoFilter();
      }
    });
  });

  const pagination = document.querySelector('[data-listing-pagination]');
  if (pagination) {
    pagination.querySelector('[data-listing-previous]').addEventListener('click', function () {
      if (currentPage > 0) {
        currentPage -= 1;
        loadListings(document.querySelector('[data-supabase-properties]'), false);
      }
    });
    pagination.querySelector('[data-listing-next]').addEventListener('click', function () {
      currentPage += 1;
      loadListings(document.querySelector('[data-supabase-properties]'), false);
    });
  }

  if (supabase) {
    grids.forEach(function (grid) {
      loadListings(grid, grid.hasAttribute('data-featured-properties'));
    });
  }

  window.addEventListener('staybnb:languagechange', function () {
    if (!supabase) return;
    grids.forEach(function (grid) {
      loadListings(grid, grid.hasAttribute('data-featured-properties'));
    });
  });
}

function setupListingForm() {
  const form = document.querySelector('#listing-form');
  if (!form) return;

  const photoInput = form.querySelector('#listing-photos');
  const photoPreview = form.querySelector('[data-listing-photo-preview]');

  if (photoInput && photoPreview) {
    photoInput.addEventListener('change', function () {
      const files = Array.from(photoInput.files || []);
      photoPreview.replaceChildren();
      files.forEach(function (file) {
        if (!file.type.startsWith('image/')) return;
        const image = document.createElement('img');
        image.alt = file.name;
        image.style.cssText = 'width:100%;height:100px;object-fit:cover;border-radius:8px;';
        const objectUrl = URL.createObjectURL(file);
        image.src = objectUrl;
        image.addEventListener('load', function () { URL.revokeObjectURL(objectUrl); }, { once: true });
        photoPreview.append(image);
      });
    });
  }

  form.addEventListener('submit', withBusyButton(form, async function () {
    if (!requireSupabase(form)) return;

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) {
      showMessage(form, 'Sign in with your host email code before submitting a listing.', true);
      return;
    }

    const accountType = await getAccountType(userData.user.id);
    if (accountType !== 'host') {
      showMessage(form, 'Only host accounts can submit a property. Sign out and use Host sign-in.', true);
      return;
    }

    const fields = new FormData(form);
    const photos = Array.from(photoInput.files || []);
    if (photos.length < 7) {
      showMessage(form, 'Please select at least 7 property photos before submitting.', true);
      photoInput.focus();
      return;
    }

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const invalidPhoto = photos.find(function (file) {
      return !allowedTypes.includes(file.type) || file.size > 10 * 1024 * 1024;
    });
    if (invalidPhoto) {
      showMessage(form, 'Each photo must be JPG, PNG or WebP and no larger than 10 MB.', true);
      return;
    }

    const uploadedPaths = [];
    try {
      const photoUrls = [];
      for (let index = 0; index < photos.length; index += 1) {
        const file = photos[index];
        const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'webp';
        const uniqueId = window.crypto && window.crypto.randomUUID
          ? window.crypto.randomUUID()
          : `${Date.now()}-${index}`;
        const path = `${userData.user.id}/${uniqueId}.${extension}`;
        const { error: uploadError } = await supabase.storage
          .from('listing-photos')
          .upload(path, file, { cacheControl: '3600', upsert: false, contentType: file.type });
        if (uploadError) throw uploadError;
        uploadedPaths.push(path);
        const { data: publicData } = supabase.storage.from('listing-photos').getPublicUrl(path);
        photoUrls.push(publicData.publicUrl);
      }

      const listing = {
        host_id: userData.user.id,
        title: String(fields.get('title')).trim(),
        description: String(fields.get('description')).trim(),
        property_type: fields.get('property_type'),
        county: String(fields.get('county')).trim(),
        city: String(fields.get('city')).trim(),
        neighborhood: String(fields.get('neighborhood')).trim(),
        bedrooms: Number(fields.get('bedrooms')),
        bathrooms: Number(fields.get('bathrooms')),
        max_guests: Number(fields.get('max_guests')),
        price_per_night_kes: Number(fields.get('price_per_night_kes')),
        instant_book: fields.get('instant_book') === 'on',
        cover_image_url: photoUrls[0],
        photo_urls: photoUrls,
        status: 'pending'
      };
      const { error: listingError } = await supabase.from('listings').insert(listing);
      if (listingError) throw listingError;

      form.reset();
      photoPreview.replaceChildren();
      showMessage(form, 'Your listing and photos were submitted for review. It will appear publicly after approval.', false);
    } catch (error) {
      if (uploadedPaths.length) {
        const { error: cleanupError } = await supabase.storage.from('listing-photos').remove(uploadedPaths);
        if (cleanupError) console.warn('Some uploaded photos could not be cleaned up:', cleanupError);
      }
      throw error;
    }
  }));
}
function localDateString(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function setupBookingForm() {
  const form = document.querySelector('#booking-form');
  if (!form) return;

  const params = new URLSearchParams(window.location.search);
  const listingId = params.get('id');
  const checkIn = form.querySelector('[name="check_in"]');
  const checkOut = form.querySelector('[name="check_out"]');
  const guestSelect = form.querySelector('[name="guest_count"]');
  const submitButton = form.querySelector('button[type="submit"]');
  const summary = document.querySelector('[data-booking-listing]');
  const today = localDateString(new Date());
  checkIn.min = today;
  checkOut.min = today;
  if (params.get('check_in')) checkIn.value = params.get('check_in');
  if (params.get('check_out')) checkOut.value = params.get('check_out');
  if (params.get('guests')) guestSelect.value = params.get('guests');
  if (checkIn.value) {
    const earliestCheckOut = new Date(`${checkIn.value}T00:00:00`);
    earliestCheckOut.setDate(earliestCheckOut.getDate() + 1);
    checkOut.min = localDateString(earliestCheckOut);
  }

  checkIn.addEventListener('change', function () {
    const nextDay = new Date(`${checkIn.value}T00:00:00`);
    nextDay.setDate(nextDay.getDate() + 1);
    checkOut.min = localDateString(nextDay);
    if (checkOut.value && checkOut.value <= checkIn.value) checkOut.value = '';
  });

  if (!listingId) {
    showMessage(form, 'Select a published property before requesting dates.', true);
    submitButton.disabled = true;
  }

  form.addEventListener('submit', withBusyButton(form, async function () {
    if (!listingId || !requireSupabase(form)) return;
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) {
      showMessage(form, 'Sign in with a guest account before requesting dates.', true);
      return;
    }
    if (await getAccountType(userData.user.id) !== 'guest') {
      showMessage(form, 'Only guest accounts can request a booking.', true);
      return;
    }

    const { error } = await supabase.rpc('request_booking', {
      p_listing_id: listingId,
      p_check_in: checkIn.value,
      p_check_out: checkOut.value,
      p_guest_count: Number(guestSelect.value)
    });
    if (error) throw error;
    showMessage(form, 'Your dates are held for 15 minutes. This is a request only; payment and host confirmation are not connected.', false);
  }));

  if (!listingId || !supabase) return;
  supabase
    .from('listings')
    .select('id,title,city,county,max_guests,price_per_night_kes')
    .eq('id', listingId)
    .eq('status', 'published')
    .single()
    .then(function (result) {
      if (result.error) throw result.error;
      const listing = result.data;
      const title = document.createElement('h2');
      title.textContent = listing.title;
      const location = document.createElement('p');
      location.textContent = `${listing.city}, ${listing.county}`;
      const price = document.createElement('p');
      price.textContent = `KES ${Number(listing.price_per_night_kes).toLocaleString('en-KE')} ${translate('/ night')}`;
      summary.replaceChildren(title, location, price);
      const options = [];
      for (let count = 1; count <= listing.max_guests; count += 1) {
        const option = document.createElement('option');
        option.value = String(count);
        option.textContent = `${count} ${translate(count === 1 ? 'guest' : 'guests')}`;
        option.selected = count === Number(params.get('guests') || 2);
        options.push(option);
      }
      guestSelect.replaceChildren(...options);
    })
    .catch(function (error) {
      console.error('Could not load booking property:', error);
      showMessage(form, 'This property is unavailable. Return to the listings page and choose another stay.', true);
      submitButton.disabled = true;
    });
}

function isValidCalendarFeedUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password;
  } catch (error) {
    return false;
  }
}

async function setupCalendarPage() {
  const form = document.querySelector('[data-calendar-source-form]');
  if (!form) return;

  const status = document.querySelector('[data-calendar-status]');
  const listingSelect = form.querySelector('[name="listing_id"]');
  const sourceList = document.querySelector('[data-calendar-sources]');
  const exportList = document.querySelector('[data-calendar-exports]');
  const setStatus = function (message, isError) {
    status.textContent = translate(message);
    status.classList.toggle('is-error', Boolean(isError));
    status.classList.toggle('is-success', Boolean(message) && !isError);
  };
  if (!supabase) {
    form.hidden = true;
    setStatus(
      supabaseInitializationError
        ? 'Supabase could not be initialized. Check your connection and reload.'
        : 'Connect Supabase before managing calendars.',
      true
    );
    sourceList.textContent = translate('Calendar management is unavailable until Supabase is configured.');
    return;
  }

  try {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) {
      form.hidden = true;
      sourceList.textContent = translate('Sign in with your host account to manage calendars.');
      setStatus('Host sign-in is required.', true);
      return;
    }
    if (await getAccountType(userData.user.id) !== 'host') {
      form.hidden = true;
      sourceList.textContent = translate('Calendar synchronization is available to host accounts.');
      setStatus('Sign in with a host account to continue.', true);
      return;
    }

    const { data: listings, error: listingsError } = await supabase
      .from('listings')
      .select('id,title,status')
      .eq('host_id', userData.user.id)
      .order('created_at', { ascending: false });
    if (listingsError) throw listingsError;
    const listingOptions = (listings || []).map(function (listing) {
      const option = document.createElement('option');
      option.value = listing.id;
      option.textContent = `${listing.title} (${listing.status})`;
      return option;
    });
    listingSelect.replaceChildren(...listingOptions);
    if (listingOptions.length === 0) {
      setStatus('Submit a property before connecting its calendar.', true);
      form.querySelector('button[type="submit"]').disabled = true;
    }

    async function refreshCalendarLists() {
      if (!listings || listings.length === 0) {
        sourceList.textContent = translate('No properties to show yet.');
        exportList.textContent = translate('An export link will appear after you submit a property.');
        return;
      }
      const listingIds = listings.map(function (listing) { return listing.id; });
      const [sourceResult, exportResult] = await Promise.all([
        supabase.from('calendar_sources')
          .select('id,listing_id,label,feed_url,active,last_synced_at,last_sync_error,created_at')
          .in('listing_id', listingIds)
          .order('created_at', { ascending: false }),
        supabase.from('calendar_exports').select('listing_id,token').in('listing_id', listingIds)
      ]);
      if (sourceResult.error) throw sourceResult.error;
      if (exportResult.error) throw exportResult.error;
      const names = new Map(listings.map(function (listing) { return [listing.id, listing.title]; }));

      sourceList.replaceChildren();
      if (!sourceResult.data.length) {
        sourceList.textContent = translate('No external calendars connected yet.');
      }
      sourceResult.data.forEach(function (source) {
        const item = document.createElement('article');
        item.className = 'calendar-item';
        const heading = document.createElement('h3');
        heading.textContent = `${source.label} — ${names.get(source.listing_id) || 'Property'}`;
        const url = document.createElement('p');
        url.className = 'calendar-feed-address';
        url.textContent = source.feed_url;
        const lastSync = document.createElement('p');
        lastSync.textContent = source.last_synced_at
          ? `${translate('Last checked:')} ${new Date(source.last_synced_at).toLocaleString()}`
          : translate('Not synchronized yet.');
        item.append(heading, url, lastSync);
        if (source.last_sync_error) {
          const error = document.createElement('p');
          error.className = 'calendar-error';
          error.textContent = source.last_sync_error;
          item.append(error);
        }

        const actions = document.createElement('div');
        actions.className = 'calendar-item-actions';
        const syncButton = document.createElement('button');
        syncButton.type = 'button';
        syncButton.className = 'btn btn-outline';
        syncButton.textContent = translate('Sync now');
        syncButton.addEventListener('click', async function () {
          syncButton.disabled = true;
          try {
            const { data, error } = await supabase.functions.invoke('sync-ical', {
              body: { sourceId: source.id }
            });
            if (error) throw error;
            if (data.failed) throw new Error(data.results[0]?.error || 'The calendar could not be synchronized.');
            setStatus('Calendar synchronized. Imported dates will block matching Stay BNB dates.', false);
            await refreshCalendarLists();
          } catch (error) {
            console.error('Could not synchronize calendar:', error);
            setStatus(`Calendar sync failed: ${getErrorMessage(error)}`, true);
          } finally {
            syncButton.disabled = false;
          }
        });
        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'btn btn-outline';
        removeButton.textContent = translate('Remove');
        removeButton.addEventListener('click', async function () {
          if (!window.confirm(`Remove "${source.label}" and its imported blocked dates?`)) return;
          removeButton.disabled = true;
          const { error } = await supabase.from('calendar_sources').delete().eq('id', source.id);
          if (error) {
            console.error('Could not remove calendar source:', error);
            setStatus(getErrorMessage(error), true);
            removeButton.disabled = false;
            return;
          }
          setStatus('Calendar removed.', false);
          await refreshCalendarLists();
        });
        actions.append(syncButton, removeButton);
        item.append(actions);
        sourceList.append(item);
      });

      exportList.replaceChildren();
      exportResult.data.forEach(function (calendar) {
        const item = document.createElement('article');
        item.className = 'calendar-item';
        const heading = document.createElement('h3');
        heading.textContent = names.get(calendar.listing_id) || 'Property';
        const link = document.createElement('a');
        link.href = `${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/ical-export?token=${encodeURIComponent(calendar.token)}`;
        link.textContent = link.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'btn btn-outline';
        copyButton.textContent = translate('Copy private export URL');
        copyButton.addEventListener('click', async function () {
          try {
            await navigator.clipboard.writeText(link.href);
            setStatus('Private export URL copied. Treat it like a password.', false);
          } catch (error) {
            console.error('Could not copy calendar export URL:', error);
            setStatus('Copy failed. Select and copy the export URL above.', true);
          }
        });
        item.append(heading, link, copyButton);
        exportList.append(item);
      });
    }

    await refreshCalendarLists();
    window.addEventListener('staybnb:languagechange', refreshCalendarLists);
    form.addEventListener('submit', withBusyButton(form, async function () {
      const fields = new FormData(form);
      const feedUrl = String(fields.get('feed_url')).trim();
      if (!isValidCalendarFeedUrl(feedUrl)) {
        setStatus('Enter a valid HTTPS calendar URL using the standard port.', true);
        return;
      }
      const { data: source, error } = await supabase.from('calendar_sources').insert({
        listing_id: String(fields.get('listing_id')),
        label: String(fields.get('label')).trim(),
        feed_url: feedUrl
      }).select('id').single();
      if (error) throw error;
      form.reset();
      await refreshCalendarLists();
      const { data, error: syncError } = await supabase.functions.invoke('sync-ical', {
        body: { sourceId: source.id }
      });
      if (syncError || data?.failed) {
        const reason = syncError ? getErrorMessage(syncError) : data.results[0]?.error;
        setStatus(`Calendar added, but its first sync failed: ${reason || 'Try Sync now.'}`, true);
        return;
      }
      setStatus('Calendar connected and synchronized. Stay BNB will recheck it about every 15 minutes.', false);
      await refreshCalendarLists();
    }));
  } catch (error) {
    console.error('Could not initialize host calendar controls:', error);
    setStatus(getErrorMessage(error), true);
  }
}

function setupDemoForms() {
  document.querySelectorAll('form:not([data-supabase-form]):not([data-stay-search])').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      alert('This feature is not connected yet.');
    });
  });
}

function setupSupportTicketForm() {
  const form = document.querySelector('[data-support-ticket-form]');
  if (!form) return;

  form.addEventListener('submit', withBusyButton(form, async function () {
    if (!requireSupabase(form)) return;

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) {
      showMessage(form, 'Sign in as a guest or host before sending a support ticket.', true);
      return;
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('first_name,last_name,account_status')
      .eq('id', userData.user.id)
      .single();
    if (profileError) throw profileError;
    if (profile.account_status !== 'active') {
      showMessage(form, 'This account is suspended and cannot submit a support ticket.', true);
      return;
    }
    if (!userData.user.email) {
      throw new Error('Your account does not have an email address for support follow-up.');
    }

    const fields = new FormData(form);
    const requesterName = [profile.first_name, profile.last_name].filter(Boolean).join(' ').trim() || 'Stay BNB user';
    const { error } = await supabase.from('support_tickets').insert({
      requester_id: userData.user.id,
      requester_name: requesterName,
      requester_email: userData.user.email,
      subject: String(fields.get('subject')).trim(),
      message: String(fields.get('message')).trim()
    });
    if (error) throw error;

    form.reset();
    showMessage(form, 'Your support ticket was sent.', false);
  }));
}

async function initialize() {
  initializeTranslations();
  setupStaySearch();
  setupDemoForms();
  setupRegisterForm();
  setupLoginForm();
  setupListingForm();

  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    try {
      const { createClient } = await import(SUPABASE_CLIENT_VERSION);
      supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    } catch (error) {
      supabaseInitializationError = error;
      console.error('Could not initialize Supabase client:', error);
    }
  }

  setupSupportTicketForm();
  await setupHomeShortcuts();
  setupPropertyGrids();
  setupBookingForm();
  await setupCalendarPage();
  if (!supabase && supabaseInitializationError) {
    const listingCount = document.querySelector('#listing-count');
    const listingGrid = document.querySelector('[data-supabase-properties]');
    if (listingCount) listingCount.textContent = 'Listings could not be loaded';
    if (listingGrid) listingGrid.replaceChildren();
    const emptyMessage = document.querySelector('[data-listings-empty]');
    if (emptyMessage) {
      emptyMessage.hidden = false;
      emptyMessage.textContent = 'Listings could not be loaded. Please try again later.';
    }
    document.querySelectorAll('[data-featured-properties]').forEach(function (grid) {
      grid.replaceChildren();
    });
    const featuredMessage = document.querySelector('[data-featured-message]');
    if (featuredMessage) featuredMessage.textContent = 'Featured listings could not be loaded.';
  }
  await loadPropertyDetail();
}

document.addEventListener('DOMContentLoaded', initialize);
