import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabase-config.js';
import { initializeTranslations, translate } from './i18n.js';

const SUPABASE_CLIENT_VERSION = 'https://esm.sh/@supabase/supabase-js@2';
const INSPECTION_BUCKET = 'inspection-evidence';
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

let supabase = null;
let adminId = null;
let dashboardLoaded = false;
function setMessage(message, isError) {
  const output = document.querySelector('[data-admin-message]');
  output.textContent = translate(message);
  output.classList.toggle('is-error', Boolean(isError));
  output.classList.toggle('is-success', Boolean(message) && !isError);
}

function setFormMessage(output, message, isError) {
  output.textContent = translate(message);
  output.classList.toggle('is-error', Boolean(isError));
  output.classList.toggle('is-success', Boolean(message) && !isError);
}

function element(tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className, onClick) {
  const control = element('button', className || 'btn btn-outline', translate(text));
  control.type = 'button';
  control.addEventListener('click', onClick);
  return control;
}

function showEmpty(target, message) {
  target.replaceChildren(element('p', 'admin-empty', translate(message)));
}

function formatTime(value) {
  if (!value) return translate('Not available');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? translate('Not available') : date.toLocaleString();
}

function profileLabel(profile) {
  const name = [profile.first_name, profile.last_name].filter(Boolean).join(' ').trim();
  return name || profile.id;
}

function setStat(name, value) {
  const output = document.querySelector(`[data-admin-stat="${name}"]`);
  if (output) output.textContent = String(value);
}

function makeSelect(options, selectedValue) {
  const select = document.createElement('select');
  options.forEach(function (option) {
    const item = document.createElement('option');
    item.value = option.value;
    item.textContent = translate(option.label);
    item.selected = option.value === selectedValue;
    select.append(item);
  });
  return select;
}

function makeFormMessage() {
  return element('p', 'admin-form-message');
}

async function callAdminRpc(name, parameters) {
  const { error } = await supabase.rpc(name, parameters);
  if (error) throw error;
}

function renderListingCard(listing, profilesById, inspectionsByListing, mode) {
  const card = element('article', 'admin-record-card');
  const heading = element('div', 'admin-record-heading');
  const title = element('h3', '', listing.title);
  const status = element('span', 'admin-status-pill', translate(listing.status));
  heading.append(title, status);

  const host = profilesById.get(listing.host_id);
  const description = element(
    'p',
    'admin-record-meta',
    `${listing.city}, ${listing.county} · ${translate('Host')}: ${host ? profileLabel(host) : listing.host_id} · ${translate('Submitted')}: ${formatTime(listing.created_at)}`
  );
  card.append(heading, description);

  const inspectionList = element('div', 'admin-inspection-list');
  const inspections = inspectionsByListing.get(listing.id) || [];
  if (inspections.length) {
    inspections.forEach(function (inspection) {
      const link = element('a', '', `${inspection.caption || translate('Inspection video')} · ${formatTime(inspection.created_at)}`);
      link.href = inspection.signedUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      inspectionList.append(link);
    });
  } else {
    inspectionList.append(element('p', 'admin-record-meta', translate('No inspection videos uploaded.')));
  }
  card.append(inspectionList);

  const uploadForm = element('form', 'admin-upload-form');
  const fileLabel = element('label', 'admin-file-label', translate('Inspection video (MP4, MOV, or WebM; max 100 MB)'));
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'video/mp4,video/quicktime,video/webm';
  fileInput.required = true;
  fileLabel.append(fileInput);
  const captionLabel = element('label', 'admin-file-label', translate('Inspection note'));
  const captionInput = document.createElement('input');
  captionInput.type = 'text';
  captionInput.maxLength = 200;
  captionInput.placeholder = translate('Optional note');
  captionLabel.append(captionInput);
  const uploadMessage = makeFormMessage();
  const uploadButton = element('button', 'btn btn-outline', translate('Upload inspection video'));
  uploadButton.type = 'submit';
  uploadForm.append(fileLabel, captionLabel, uploadButton, uploadMessage);
  uploadForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!ALLOWED_VIDEO_TYPES.has(file.type) || file.size > MAX_VIDEO_BYTES) {
      setFormMessage(uploadMessage, 'Choose an MP4, MOV, or WebM video under 100 MB.', true);
      return;
    }

    uploadButton.disabled = true;
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
    const storagePath = `${listing.id}/${crypto.randomUUID()}-${safeName}`;
    try {
      const { error: uploadError } = await supabase.storage
        .from(INSPECTION_BUCKET)
        .upload(storagePath, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;

      const { error: recordError } = await supabase.from('listing_inspections').insert({
        listing_id: listing.id,
        storage_path: storagePath,
        caption: captionInput.value.trim(),
        uploaded_by: adminId
      });
      if (recordError) {
        const { error: cleanupError } = await supabase.storage
          .from(INSPECTION_BUCKET)
          .remove([storagePath]);
        if (cleanupError) console.error('Could not remove unreferenced inspection video:', cleanupError);
        throw recordError;
      }

      setFormMessage(uploadMessage, 'Inspection video uploaded.', false);
      await refreshAdminData();
    } catch (error) {
      console.error('Could not upload inspection video:', error);
      setFormMessage(uploadMessage, error.message || 'Could not upload inspection video.', true);
    } finally {
      uploadButton.disabled = false;
    }
  });
  card.append(uploadForm);

  const actions = element('div', 'admin-record-actions');
  if (mode === 'queue') {
    actions.append(
      button('Approve listing', 'btn btn-primary', () => updateListing(listing, 'published', false)),
      button('Reject listing', 'btn btn-outline admin-danger-button', () => updateListing(listing, 'rejected', false))
    );
  } else if (mode === 'archived') {
    const host = profilesById.get(listing.host_id);
    const restore = button('Restore listing', 'btn btn-primary', () => updateListing(listing, 'published', false));
    restore.disabled = host && host.account_status !== 'active';
    actions.append(restore);
  } else {
    actions.append(button(
      listing.is_verified ? 'Remove verified badge' : 'Mark as verified',
      listing.is_verified ? 'btn btn-outline admin-danger-button' : 'btn btn-primary',
      () => updateListing(listing, 'published', !listing.is_verified)
    ));
  }
  card.append(actions);
  return card;
}

async function updateListing(listing, status, isVerified) {
  const action = status === 'rejected'
    ? 'Reject this property listing?'
    : status === 'published' && listing.status !== 'published'
      ? 'Publish this property listing?'
      : 'Save this property review?';
  if (!window.confirm(translate(action))) return;
  try {
    await callAdminRpc('admin_review_listing', {
      p_listing_id: listing.id,
      p_status: status,
      p_is_verified: isVerified
    });
    setMessage('Property review saved.', false);
    await refreshAdminData();
  } catch (error) {
    console.error('Could not update property review:', error);
    setMessage(error.message || 'Could not update property review.', true);
  }
}

function renderBooking(booking, profilesById, listingsById) {
  const card = element('article', 'admin-record-card');
  const listing = listingsById.get(booking.listing_id);
  const guest = profilesById.get(booking.guest_id);
  const heading = element('div', 'admin-record-heading');
  heading.append(
    element('h3', '', listing ? listing.title : booking.listing_id),
    element('span', 'admin-status-pill', translate(booking.status))
  );
  const details = element(
    'p',
    'admin-record-meta',
    `${translate('Guest')}: ${guest ? profileLabel(guest) : booking.guest_id} · ${booking.check_in} → ${booking.check_out} · ${translate('Guests')}: ${booking.guest_count}`
  );
  const created = element(
    'p',
    'admin-record-meta',
    `${translate('Created')}: ${formatTime(booking.created_at)} · ${translate('Hold expires')}: ${formatTime(booking.hold_expires_at)}`
  );
  card.append(heading, details, created);
  return card;
}

function renderDispute(dispute, bookingsById, profilesById) {
  const card = element('article', 'admin-record-card');
  const booking = bookingsById.get(dispute.booking_id);
  const openedBy = profilesById.get(dispute.opened_by);
  const heading = element('div', 'admin-record-heading');
  heading.append(
    element('h3', '', `${dispute.category} · ${booking ? booking.id.slice(0, 8) : dispute.booking_id.slice(0, 8)}`),
    element('span', 'admin-status-pill', translate(dispute.status))
  );
  card.append(
    heading,
    element('p', 'admin-record-meta', `${translate('Opened by')}: ${openedBy ? profileLabel(openedBy) : dispute.opened_by} · ${formatTime(dispute.created_at)}`),
    element('p', 'admin-record-copy', dispute.description)
  );

  const form = element('form', 'admin-triage-form');
  const statusSelect = makeSelect([
    { value: 'open', label: 'open' },
    { value: 'under_review', label: 'Under review' },
    { value: 'resolved', label: 'resolved' }
  ], dispute.status);
  const resolution = document.createElement('textarea');
  resolution.rows = 2;
  resolution.maxLength = 5000;
  resolution.value = dispute.admin_resolution || '';
  resolution.setAttribute('aria-label', translate('Resolution notes'));
  const output = makeFormMessage();
  const save = element('button', 'btn btn-outline', translate('Save dispute'));
  save.type = 'submit';
  form.append(statusSelect, resolution, save, output);
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    save.disabled = true;
    try {
      await callAdminRpc('admin_update_booking_dispute', {
        p_dispute_id: dispute.id,
        p_status: statusSelect.value,
        p_resolution: resolution.value
      });
      setFormMessage(output, 'Dispute updated.', false);
      await refreshAdminData();
    } catch (error) {
      console.error('Could not update dispute:', error);
      setFormMessage(output, error.message || 'Could not update dispute.', true);
    } finally {
      save.disabled = false;
    }
  });
  card.append(form);
  return card;
}

function renderUser(profile) {
  const card = element('article', 'admin-record-card admin-user-card');
  const heading = element('div', 'admin-record-heading');
  heading.append(
    element('h3', '', profileLabel(profile)),
    element('span', 'admin-status-pill', translate(profile.account_status))
  );
  const details = element(
    'p',
    'admin-record-meta',
    `${translate(profile.account_type === 'host' ? 'Host' : 'Guest')} · ${profile.phone || translate('No phone number')} · ${translate('Joined')}: ${formatTime(profile.created_at)}`
  );
  const action = button(
    profile.account_status === 'suspended' ? 'Restore account' : 'Suspend account',
    profile.account_status === 'suspended' ? 'btn btn-primary' : 'btn btn-outline admin-danger-button',
    async () => {
      const nextStatus = profile.account_status === 'suspended' ? 'active' : 'suspended';
      if (!window.confirm(translate(nextStatus === 'suspended' ? 'Suspend this account?' : 'Restore this account?'))) return;
      action.disabled = true;
      try {
        await callAdminRpc('admin_set_account_status', {
          p_user_id: profile.id,
          p_status: nextStatus
        });
        setMessage('Account status updated.', false);
        await refreshAdminData();
      } catch (error) {
        console.error('Could not update account status:', error);
        setMessage(error.message || 'Could not update account status.', true);
      } finally {
        action.disabled = false;
      }
    }
  );
  if (profile.id === adminId) {
    action.disabled = true;
    action.title = translate('You cannot suspend your own administrator account');
  }
  card.append(heading, details, action);
  return card;
}

function renderSupportTicket(ticket, profilesById) {
  const card = element('article', 'admin-record-card');
  const requester = profilesById.get(ticket.requester_id);
  const heading = element('div', 'admin-record-heading');
  heading.append(
    element('h3', '', ticket.subject),
    element('span', 'admin-status-pill', translate(ticket.status))
  );
  card.append(
    heading,
    element('p', 'admin-record-meta', `${requester ? profileLabel(requester) : ticket.requester_name} · ${ticket.requester_email} · ${formatTime(ticket.created_at)}`),
    element('p', 'admin-record-copy', ticket.message)
  );

  const form = element('form', 'admin-triage-form');
  const statusSelect = makeSelect([
    { value: 'open', label: 'open' },
    { value: 'in_progress', label: 'In progress' },
    { value: 'resolved', label: 'resolved' }
  ], ticket.status);
  const prioritySelect = makeSelect([
    { value: 'normal', label: 'Normal' },
    { value: 'high', label: 'High' },
    { value: 'urgent', label: 'Urgent' }
  ], ticket.priority);
  const notes = document.createElement('textarea');
  notes.rows = 2;
  notes.maxLength = 5000;
  notes.value = ticket.admin_note || '';
  notes.setAttribute('aria-label', translate('Internal support notes'));
  const output = makeFormMessage();
  const save = element('button', 'btn btn-outline', translate('Save ticket'));
  save.type = 'submit';
  form.append(statusSelect, prioritySelect, notes, save, output);
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    save.disabled = true;
    try {
      await callAdminRpc('admin_update_support_ticket', {
        p_ticket_id: ticket.id,
        p_status: statusSelect.value,
        p_priority: prioritySelect.value,
        p_admin_note: notes.value
      });
      setFormMessage(output, 'Support ticket updated.', false);
      await refreshAdminData();
    } catch (error) {
      console.error('Could not update support ticket:', error);
      setFormMessage(output, error.message || 'Could not update support ticket.', true);
    } finally {
      save.disabled = false;
    }
  });
  card.append(form);
  return card;
}

function renderAmbassador(metric) {
  const card = element('article', 'admin-record-card');
  const heading = element('div', 'admin-record-heading');
  heading.append(
    element('h3', '', `${metric.first_name} ${metric.last_name}`.trim() || metric.ambassador_id),
    element('span', 'admin-status-pill', translate(metric.active ? 'active' : 'inactive'))
  );
  card.append(
    heading,
    element(
      'p',
      'admin-record-meta',
      `${metric.county} · ${translate('Attributed hosts')}: ${metric.referred_hosts} · ${translate('Published listings')}: ${metric.published_listings} · ${translate('Booking requests')}: ${metric.booking_requests}`
    )
  );
  if (metric.active) {
    card.append(button('Pause ambassador', 'btn btn-outline admin-danger-button', async () => {
      if (!window.confirm(translate('Pause this regional ambassador?'))) return;
      try {
        await callAdminRpc('admin_set_regional_ambassador', {
          p_profile_id: metric.ambassador_id,
          p_county: metric.county,
          p_active: false
        });
        await refreshAdminData();
      } catch (error) {
        console.error('Could not pause regional ambassador:', error);
        setMessage(error.message || 'Could not pause regional ambassador.', true);
      }
    }));
  }
  return card;
}

function renderAudit(entry, profilesById) {
  const card = element('article', 'admin-record-card admin-audit-card');
  const admin = profilesById.get(entry.admin_id);
  card.append(
    element('strong', '', translate(entry.action)),
    element(
      'span',
      'admin-record-meta',
      `${translate('Administrator')}: ${admin ? profileLabel(admin) : entry.admin_id} · ${entry.entity_type} ${entry.entity_id} · ${formatTime(entry.created_at)}`
    )
  );
  const details = Object.entries(entry.details || {})
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(' · ');
  if (details) card.append(element('p', 'admin-record-meta', details));
  return card;
}

function updateBookingOptions(bookings, listingsById) {
  const select = document.querySelector('#admin-dispute-booking');
  const previous = select.value;
  select.replaceChildren();
  bookings.forEach(function (booking) {
    const option = document.createElement('option');
    option.value = booking.id;
    const listing = listingsById.get(booking.listing_id);
    option.textContent = `${listing ? listing.title : booking.listing_id} · ${booking.check_in} → ${booking.check_out} · ${translate(booking.status)}`;
    select.append(option);
  });
  if (bookings.some((booking) => booking.id === previous)) select.value = previous;
}

function updateAmbassadorOptions(metrics) {
  const select = document.querySelector('#admin-referral-ambassador');
  const previous = select.value;
  select.replaceChildren();
  const active = metrics.filter((metric) => metric.active);
  active.forEach(function (metric) {
    const option = document.createElement('option');
    option.value = metric.ambassador_id;
    option.textContent = `${metric.first_name} ${metric.last_name} · ${metric.county}`.trim();
    select.append(option);
  });
  if (active.some((metric) => metric.ambassador_id === previous)) select.value = previous;
}

function updateProfileOptions(profiles) {
  const ambassadorSelect = document.querySelector('#admin-ambassador-profile');
  const hostSelect = document.querySelector('#admin-referral-host');
  const previousAmbassador = ambassadorSelect.value;
  const previousHost = hostSelect.value;
  ambassadorSelect.replaceChildren();
  hostSelect.replaceChildren();

  profiles.forEach(function (profile) {
    const ambassadorOption = document.createElement('option');
    ambassadorOption.value = profile.id;
    ambassadorOption.textContent = `${profileLabel(profile)} · ${translate(profile.account_type)}`;
    ambassadorSelect.append(ambassadorOption);

    if (profile.account_type === 'host') {
      const hostOption = document.createElement('option');
      hostOption.value = profile.id;
      hostOption.textContent = profileLabel(profile);
      hostSelect.append(hostOption);
    }
  });
  if (profiles.some((profile) => profile.id === previousAmbassador)) ambassadorSelect.value = previousAmbassador;
  if (profiles.some((profile) => profile.id === previousHost && profile.account_type === 'host')) {
    hostSelect.value = previousHost;
  }
}

function renderCollections(data) {
  const profilesById = new Map(data.profiles.map((profile) => [profile.id, profile]));
  const listings = [...data.pendingListings, ...data.publishedListings, ...data.archivedListings];
  const listingsById = new Map(listings.map((listing) => [listing.id, listing]));
  const bookingsById = new Map(data.bookings.map((booking) => [booking.id, booking]));
  const inspectionsByListing = new Map();
  data.inspections.forEach(function (inspection) {
    const records = inspectionsByListing.get(inspection.listing_id) || [];
    records.push(inspection);
    inspectionsByListing.set(inspection.listing_id, records);
  });

  const queue = data.pendingListings;
  const published = data.publishedListings;
  const archived = data.archivedListings;
  const queueTarget = document.querySelector('[data-admin-listing-queue]');
  const publishedTarget = document.querySelector('[data-admin-published-listings]');
  queueTarget.replaceChildren(...queue.map((listing) => renderListingCard(listing, profilesById, inspectionsByListing, 'queue')));
  publishedTarget.replaceChildren(...published.map((listing) => renderListingCard(listing, profilesById, inspectionsByListing, 'published')));
  if (!queue.length) showEmpty(queueTarget, 'No properties are awaiting review.');
  if (!published.length) showEmpty(publishedTarget, 'No published properties found.');

  const archivedTarget = document.querySelector('[data-admin-archived-listings]');
  archivedTarget.replaceChildren(...archived.map((listing) => renderListingCard(listing, profilesById, inspectionsByListing, 'archived')));
  if (!archived.length) showEmpty(archivedTarget, 'No archived properties found.');

  const bookingsTarget = document.querySelector('[data-admin-bookings]');
  bookingsTarget.replaceChildren(...data.bookings.map((booking) => renderBooking(booking, profilesById, listingsById)));
  if (!data.bookings.length) showEmpty(bookingsTarget, 'No booking requests found.');
  updateBookingOptions(data.bookings, listingsById);

  const disputesTarget = document.querySelector('[data-admin-disputes]');
  disputesTarget.replaceChildren(...data.disputes.map((dispute) => renderDispute(dispute, bookingsById, profilesById)));
  if (!data.disputes.length) showEmpty(disputesTarget, 'No disputes have been recorded.');

  const usersTarget = document.querySelector('[data-admin-users]');
  usersTarget.replaceChildren(...data.profiles.map(renderUser));
  if (!data.profiles.length) showEmpty(usersTarget, 'No user profiles found.');

  const ticketsTarget = document.querySelector('[data-admin-tickets]');
  ticketsTarget.replaceChildren(...data.tickets.map((ticket) => renderSupportTicket(ticket, profilesById)));
  if (!data.tickets.length) showEmpty(ticketsTarget, 'No support tickets have been submitted.');

  const ambassadorsTarget = document.querySelector('[data-admin-ambassadors]');
  ambassadorsTarget.replaceChildren(...data.ambassadors.map(renderAmbassador));
  if (!data.ambassadors.length) showEmpty(ambassadorsTarget, 'No regional ambassadors assigned.');

  const auditTarget = document.querySelector('[data-admin-audit]');
  auditTarget.replaceChildren(...data.audit.map((entry) => renderAudit(entry, profilesById)));
  if (!data.audit.length) showEmpty(auditTarget, 'No admin activity recorded yet.');

  updateProfileOptions(data.profiles);
  updateAmbassadorOptions(data.ambassadors);
  setStat('pending-listings', queue.length);
  setStat('active-bookings', data.bookings.filter((booking) => (
    booking.status === 'confirmed'
    || (booking.status === 'pending' && booking.hold_expires_at && new Date(booking.hold_expires_at) > new Date())
  )).length);
  setStat('open-disputes', data.disputes.filter((dispute) => dispute.status !== 'resolved').length);
  setStat('open-tickets', data.tickets.filter((ticket) => ticket.status !== 'resolved').length);
}

async function readResult(query, label) {
  const { data, error } = await query;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data || [];
}

async function refreshAdminData() {
  if (!dashboardLoaded) return;
  const results = await Promise.all([
    readResult(
      supabase.from('listings')
        .select('id,title,city,county,status,is_verified,host_id,created_at')
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(100),
      'Could not load property review queue'
    ),
    readResult(
      supabase.from('listings')
        .select('id,title,city,county,status,is_verified,host_id,created_at')
        .eq('status', 'published')
        .order('created_at', { ascending: false })
        .limit(100),
      'Could not load published properties'
    ),
    readResult(
      supabase.from('listings')
        .select('id,title,city,county,status,is_verified,host_id,created_at')
        .eq('status', 'archived')
        .order('created_at', { ascending: false })
        .limit(100),
      'Could not load archived properties'
    ),
    readResult(
      supabase.from('profiles')
        .select('id,first_name,last_name,phone,account_type,account_status,created_at')
        .order('created_at', { ascending: false })
        .limit(200),
      'Could not load user accounts'
    ),
    readResult(
      supabase.from('bookings')
        .select('id,listing_id,guest_id,check_in,check_out,guest_count,status,hold_expires_at,created_at')
        .order('created_at', { ascending: false })
        .limit(100),
      'Could not load booking requests'
    ),
    readResult(
      supabase.from('booking_disputes')
        .select('id,booking_id,opened_by,category,description,status,admin_resolution,created_at')
        .order('created_at', { ascending: false })
        .limit(100),
      'Could not load booking disputes'
    ),
    readResult(
      supabase.from('support_tickets')
        .select('id,requester_id,requester_name,requester_email,subject,message,status,priority,admin_note,created_at')
        .order('created_at', { ascending: false })
        .limit(100),
      'Could not load support tickets'
    ),
    readResult(
      supabase.from('listing_inspections')
        .select('id,listing_id,storage_path,caption,created_at')
        .order('created_at', { ascending: false })
        .limit(300),
      'Could not load inspection evidence'
    ),
    readResult(
      supabase.from('admin_audit_log')
        .select('id,admin_id,action,entity_type,entity_id,details,created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      'Could not load admin activity'
    ),
    (async function () {
      const { data, error } = await supabase.rpc('admin_get_ambassador_metrics');
      if (error) throw new Error(`Could not load ambassador metrics: ${error.message}`);
      return data || [];
    })()
  ]);
  const [pendingListings, publishedListings, archivedListings, profiles, bookings, disputes, tickets, inspections, audit, ambassadors] = results;
  const listingIds = new Set([...pendingListings, ...publishedListings, ...archivedListings].map((listing) => listing.id));
  const visibleInspections = inspections.filter((inspection) => listingIds.has(inspection.listing_id));
  const signedInspections = await Promise.all(visibleInspections.map(async function (inspection) {
    const { data, error } = await supabase.storage
      .from(INSPECTION_BUCKET)
      .createSignedUrl(inspection.storage_path, 3600);
    if (error) throw new Error(`Could not create an inspection video link: ${error.message}`);
    return { ...inspection, signedUrl: data.signedUrl };
  }));
  renderCollections({
    pendingListings,
    publishedListings,
    archivedListings,
    profiles,
    bookings,
    disputes,
    tickets,
    inspections: signedInspections,
    audit,
    ambassadors
  });
}

function bindForm(formSelector, messageSelector, callback) {
  const form = document.querySelector(formSelector);
  const output = document.querySelector(messageSelector);
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await callback(new FormData(form));
      form.reset();
      setFormMessage(output, 'Changes saved.', false);
      await refreshAdminData();
    } catch (error) {
      console.error('Admin operation failed:', error);
      setFormMessage(output, error.message || 'Could not save changes.', true);
    } finally {
      submit.disabled = false;
    }
  });
}

function bindAdminForms() {
  bindForm('[data-admin-dispute-form]', '[data-admin-dispute-message]', async function (fields) {
    const { error } = await supabase.rpc('admin_create_booking_dispute', {
      p_booking_id: String(fields.get('booking_id')),
      p_category: String(fields.get('category')),
      p_description: String(fields.get('description')).trim()
    });
    if (error) throw error;
  });

  bindForm('[data-admin-ambassador-form]', '[data-admin-ambassador-message]', async function (fields) {
    const { error } = await supabase.rpc('admin_set_regional_ambassador', {
      p_profile_id: String(fields.get('profile_id')),
      p_county: String(fields.get('county')).trim(),
      p_active: true
    });
    if (error) throw error;
  });

  bindForm('[data-admin-referral-form]', '[data-admin-referral-message]', async function (fields) {
    const { error } = await supabase.rpc('admin_assign_ambassador_host', {
      p_ambassador_id: String(fields.get('ambassador_id')),
      p_host_id: String(fields.get('host_id'))
    });
    if (error) throw error;
  });
}

async function initializeAdmin() {
  initializeTranslations();
  const login = document.querySelector('[data-admin-login]');
  const signOut = document.querySelector('[data-admin-sign-out]');

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    setMessage('Supabase is not configured. Set the project URL and publishable anon key before using the operations center.', true);
    return;
  }

  try {
    const { createClient } = await import(SUPABASE_CLIENT_VERSION);
    supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) {
      setMessage('Sign in with an administrator account to continue.', true);
      return;
    }

    const { data: isAdmin, error: adminError } = await supabase.rpc('is_platform_admin');
    if (adminError) throw adminError;
    if (!isAdmin) {
      setMessage('This account does not have administrator access.', true);
      return;
    }

    adminId = userData.user.id;
    dashboardLoaded = true;
    login.hidden = true;
    signOut.hidden = false;
    signOut.addEventListener('click', async function () {
      signOut.disabled = true;
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('Could not sign out administrator:', error);
        setMessage(error.message || 'Could not sign out.', true);
        signOut.disabled = false;
        return;
      }
      window.location.assign('login.html');
    });

    document.querySelector('[data-admin-dashboard]').hidden = false;
    bindAdminForms();
    window.addEventListener('staybnb:languagechange', function () {
      refreshAdminData().catch(function (error) {
        console.error('Could not reload the operations dashboard:', error);
        setMessage(error.message || 'Could not reload the operations dashboard.', true);
      });
    });
    await refreshAdminData();
    setMessage('', false);
  } catch (error) {
    console.error('Could not initialize the admin operations center:', error);
    setMessage(error.message || 'Could not load administrator access. Apply the operations schema and try again.', true);
  }
}

document.addEventListener('DOMContentLoaded', initializeAdmin);
