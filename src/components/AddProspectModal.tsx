import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { isValidEmail, toSafeExternalHref } from '../utils/outreachLogic.ts';

interface AddProspectModalProps {
  open: boolean;
  onClose: () => void;
  onAdd: (input: {
    companyName: string;
    contactName: string;
    contactRole: string;
    email: string;
    instagramHandle: string;
    facebookHandle: string;
    website: string;
    location: string;
    fitReason: string;
  }) => Promise<void>;
}

export function AddProspectModal({ open, onClose, onAdd }: AddProspectModalProps) {
  const [companyName, setCompanyName] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactRole, setContactRole] = useState('');
  const [email, setEmail] = useState('');
  const [instagramHandle, setInstagramHandle] = useState('');
  const [facebookHandle, setFacebookHandle] = useState('');
  const [website, setWebsite] = useState('');
  const [location, setLocation] = useState('');
  const [fitReason, setFitReason] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCompanyName('');
    setContactName('');
    setContactRole('');
    setEmail('');
    setInstagramHandle('');
    setFacebookHandle('');
    setWebsite('');
    setLocation('');
    setFitReason('');
    setError('');
  }, [open]);

  useEffect(() => {
    if (!open || isSaving) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isSaving, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!companyName.trim()) {
      setError('Company name is required.');
      return;
    }
    if (email.trim() && !isValidEmail(email)) {
      setError('Please enter a valid email address or leave it blank.');
      return;
    }
    const rawWebsite = website.trim();
    const normalizedWebsite = rawWebsite ? toSafeExternalHref(rawWebsite) : '';
    if (rawWebsite && !normalizedWebsite) {
      setError('Please enter a valid http/https website URL (e.g. https://northstar.com) or leave it blank.');
      return;
    }
    setError('');
    setIsSaving(true);
    try {
      await onAdd({
        companyName: companyName.trim(),
        contactName: contactName.trim(),
        contactRole: contactRole.trim(),
        email: email.trim().toLowerCase(),
        instagramHandle: instagramHandle.trim(),
        facebookHandle: facebookHandle.trim(),
        website: normalizedWebsite,
        location: location.trim(),
        fitReason: fitReason.trim(),
      });
      setCompanyName('');
      setContactName('');
      setContactRole('');
      setEmail('');
      setInstagramHandle('');
      setFacebookHandle('');
      setWebsite('');
      setLocation('');
      setFitReason('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add prospect');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#141517]/55 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-prospect-title"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bg-white border border-[#E2DFD7] rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 id="add-prospect-title" className="font-display text-lg font-semibold text-[#141517]">
            Add Customer Lead
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add lead modal"
            className="p-1.5 text-zinc-400 hover:text-[#141517] rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="add-lead-company" className="block text-xs font-medium text-zinc-700">
              Company name
            </label>
            <input
              id="add-lead-company"
              type="text"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="e.g. Northstar Roasters"
              maxLength={160}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="add-lead-email" className="block text-xs font-medium text-zinc-700">
              Email address
            </label>
            <input
              id="add-lead-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="team@northstar.com"
              maxLength={200}
              className="w-full h-9 px-3 text-sm font-mono bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="add-lead-contact" className="block text-xs font-medium text-zinc-700">
              Contact name
            </label>
            <input
              id="add-lead-contact"
              type="text"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Jordan Patel"
              maxLength={120}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="add-lead-role" className="block text-xs font-medium text-zinc-700">
              Role
            </label>
            <input
              id="add-lead-role"
              type="text"
              value={contactRole}
              onChange={(e) => setContactRole(e.target.value)}
              placeholder="Operations Director"
              maxLength={120}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="add-lead-website" className="block text-xs font-medium text-zinc-700">
              Website URL
            </label>
            <input
              id="add-lead-website"
              type="text"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              placeholder="https://northstar.com"
              maxLength={300}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="add-lead-location" className="block text-xs font-medium text-zinc-700">
              Location
            </label>
            <input
              id="add-lead-location"
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Seattle, WA"
              maxLength={120}
              className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="add-lead-ig" className="block text-xs font-medium text-zinc-700">
              Instagram handle
            </label>
            <input
              id="add-lead-ig"
              type="text"
              value={instagramHandle}
              onChange={(e) => setInstagramHandle(e.target.value)}
              placeholder="@northstarroasters"
              maxLength={60}
              className="w-full h-9 px-3 text-sm font-mono bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="add-lead-fb" className="block text-xs font-medium text-zinc-700">
              Facebook Page / URL
            </label>
            <input
              id="add-lead-fb"
              type="text"
              value={facebookHandle}
              onChange={(e) => setFacebookHandle(e.target.value)}
              placeholder="https://facebook.com/northstar"
              maxLength={140}
              className="w-full h-9 px-3 text-sm font-mono bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="add-lead-fit" className="block text-xs font-medium text-zinc-700">
            Why they fit
          </label>
          <input
            id="add-lead-fit"
            type="text"
            value={fitReason}
            onChange={(e) => setFitReason(e.target.value)}
            placeholder="Runs wholesale coffee subscriptions"
            maxLength={600}
            className="w-full h-9 px-3 text-sm bg-[#FAF9F5] border border-[#E2DFD7] rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-[#0F766E] focus:bg-white"
          />
        </div>

        {error && (
          <p
            role="alert"
            className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5"
          >
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 text-sm font-medium text-[#141517] bg-[#F5F4EF] hover:bg-[#EAE7DF] border border-[#D6D3CB] rounded-lg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="h-9 px-5 text-sm font-semibold text-white bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 rounded-lg"
          >
            {isSaving ? 'Adding...' : 'Add Lead'}
          </button>
        </div>
      </form>
    </div>
  );
}
