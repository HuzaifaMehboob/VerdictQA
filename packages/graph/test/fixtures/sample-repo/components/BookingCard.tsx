import type { Booking } from '../lib/types';
import * as numbers from '../lib/utils/numbers';
import { Button } from './Button';

export const BookingCard = ({ booking }: { booking: Booking }) => (
  <article>
    <p>{numbers.clamp(booking.guests, numbers.MAX_GUESTS)} guests</p>
    <Button>Cancel</Button>
  </article>
);
