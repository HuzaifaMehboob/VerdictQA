import Link from 'next/link';
import { BookingCard } from '../components/BookingCard';
import { Button } from '../components/Button';
import { formatDate as fmt } from '../lib/format';
import { slugify } from '../lib/utils';

export default function HomePage() {
  return (
    <main>
      <h1>{fmt('2026-12-05')}</h1>
      <BookingCard booking={{ id: 'b1', guests: 2, status: 'pending' }} />
      <Link href={`/bookings/${slugify('b1')}`}>
        <Button>View booking</Button>
      </Link>
    </main>
  );
}
