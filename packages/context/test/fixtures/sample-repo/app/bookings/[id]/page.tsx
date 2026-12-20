import type { Booking } from '../../../lib/types';
import { BookingService } from '../../../lib/booking-service';
import { BookingCard } from '../../../components/BookingCard';
import config from '../../../lib/config';
import { outer } from '../../../lib/schedule';

const service = new BookingService();

function find(id: string): Booking {
  return { id, guests: outer(2), status: 'pending' };
}

function cancelBooking(id: string) {
  service.cancel(find(id));
}

export default function BookingPage({ params }: { params: { id: string } }) {
  return (
    <section>
      <h1>{config.siteName}</h1>
      <BookingCard booking={find(params.id)} />
    </section>
  );
}
