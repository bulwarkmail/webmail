"use client";

import { useEffect } from "react";
import type { ContactCard, Email } from "@/lib/jmap/types";
import { useRouter } from "@/i18n/navigation";
import { buildContactsPath } from "@/lib/deep-links";
import { useDeviceDetection } from "@/hooks/use-media-query";
import { useQuietState } from "@/hooks/use-quiet-state";
import { useContactStore } from "@/stores/contact-store";
import { usePolicyStore } from "@/stores/policy-store";
import type { CardAnchor } from "./recipient-popover";

/**
 * The people of the open message the user looks up: the contact side panel
 * for a name or picture in the header (the contacts page on a phone), and
 * the card for an @mention in the body. Both close on another message.
 */
export function useReaderContactCards({ email }: {
  email: Email | null;
}) {
  // Contact sidebar state
  const [contactSidebarEmail, setContactSidebarEmail] = useQuietState<string | null>(null);
  const contacts = useContactStore((s) => s.contacts);
  const { isMobile: isMobileDevice } = useDeviceDetection();
  const router = useRouter();

  const handleViewContactSidebar = (contact: ContactCard | null, recipientEmail: string) => {
    if (isMobileDevice) {
      // No room for a sidebar on mobile - send the user to the contacts page
      // with params describing what to show. The `from=email` flag turns the
      // page's mobile back button into a router.back() that returns here.
      const allRecipients = [
        ...(email?.from || []),
        ...(email?.to || []),
        ...(email?.cc || []),
        ...(email?.bcc || []),
        ...(email?.replyTo || []),
      ];
      const recipientName = allRecipients.find(
        (r) => r.email.toLowerCase() === recipientEmail.toLowerCase()
      )?.name;
      // Canonical contact permalink (#733); `from=email` keeps the mobile back
      // button pointing at the message the user came from.
      const params = new URLSearchParams({ from: 'email' });
      let path: string;
      if (contact) {
        path = buildContactsPath({ contactId: contact.id });
      } else {
        path = '/contacts/new';
        params.set('email', recipientEmail);
        if (recipientName) params.set('name', recipientName);
      }
      router.push(`${path}?${params.toString()}`);
      return;
    }
    setContactSidebarEmail(recipientEmail);
  };
  // Contacts turned off by the admin: no contact card, no "Add to contacts",
  // and no trip to the contacts page from a name or the sender's picture.
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled('contactsEnabled'));
  const viewContact = contactsEnabled ? handleViewContactSidebar : undefined;

  const sidebarContact = contactSidebarEmail
    ? contacts.find((c) => {
        if (!c.emails) return false;
        return Object.values(c.emails).some(
          (e) => e.address.toLowerCase() === contactSidebarEmail.toLowerCase()
        );
      }) ?? null
    : null;

  // Close contact sidebar when email changes
  useEffect(() => {
    setContactSidebarEmail(null);
  }, [email?.id, setContactSidebarEmail]);

  // An @mention clicked in the message body: the card for that person, as
  // for a name in the header, instead of starting a new message.
  const [bodyMention, setBodyMention] = useQuietState<{ email: string; anchor: CardAnchor } | null>(null);
  useEffect(() => {
    setBodyMention(null);
  }, [email?.id, setBodyMention]);
  return { contactSidebarEmail, setContactSidebarEmail, isMobileDevice, router, contactsEnabled, viewContact, sidebarContact, bodyMention, setBodyMention };
}
