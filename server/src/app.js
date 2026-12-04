// Main application setup and routing
import express from 'express';
import { subscriptionRoutes, administratorRoutes } from './routes/subscriptionRoutes.js';
import { subscriptionQuotaError } from './services/subscriptionService.js';
import healthRoutes from './routes/healthRoutes.js';
import authRoutes from './routes/authRoutes.js';
import bookingRoutes from './routes/bookingRoutes.js';
import clientBookingRoutes from './routes/clientBookingRoutes.js';
import calendarRoutes from './routes/calendarRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import photographerClientsRoutes from './routes/photographerClientsRoutes.js';
import photographerServicesRoutes from './routes/photographerServicesRoutes.js';
import photographerInvoicesRoutes from './routes/photographerInvoicesRoutes.js';
import photographerGalleriesRoutes from './routes/photographerGalleriesRoutes.js';
import photographerWebsiteRoutes from './routes/photographerWebsiteRoutes.js';
import photographerSettingsRoutes from './routes/photographerSettingsRoutes.js';
import clientAccountRoutes from './routes/clientAccountRoutes.js';
import clientInvoicesRoutes from './routes/clientInvoicesRoutes.js';
import clientGalleriesRoutes from './routes/clientGalleriesRoutes.js';
import clientMessagesRoutes from './routes/clientMessagesRoutes.js';
import clientReviewsRoutes from './routes/clientReviewsRoutes.js';
import photographerMessagesRoutes from './routes/photographerMessagesRoutes.js';
import messageNotificationRoutes from './routes/messageNotificationRoutes.js';
import photographerReviewsRoutes from './routes/photographerReviewsRoutes.js';
import publicWebsiteRoutes from './routes/publicWebsiteRoutes.js';

// Create an Express application instance
const app = express();

// Middleware to parse JSON request bodies
app.use(express.json());

// Register route handlers for various API endpoints
app.use('/api/health', healthRoutes);
app.use('/api/public', publicWebsiteRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/photographer/subscription', subscriptionRoutes);
app.use('/api/admin', administratorRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/client/bookings', clientBookingRoutes);
app.use('/api/client', clientAccountRoutes);
app.use('/api/client/invoices', clientInvoicesRoutes);
app.use('/api/client/galleries', clientGalleriesRoutes);
app.use('/api/client/messages', clientMessagesRoutes);
app.use('/api/client/reviews', clientReviewsRoutes);
app.use('/api/photographer/messages', photographerMessagesRoutes);
app.use('/api/photographer/reviews', photographerReviewsRoutes);
app.use('/api/messages', messageNotificationRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/photographer/clients', photographerClientsRoutes);
app.use('/api/photographer/services', photographerServicesRoutes);
app.use('/api/photographer/invoices', photographerInvoicesRoutes);
app.use('/api/photographer/galleries', photographerGalleriesRoutes);
app.use('/api/photographer/website', photographerWebsiteRoutes);
app.use('/api/photographer/settings', photographerSettingsRoutes);

app.use((req, res) => {
    res.status(404).json({
        success: false,
        error: {
            code: 'NOT_FOUND',
            message: 'API endpoint not found.',
        },
    });
});

// Consistent server-side error response. Avoid leaking internal details.
// Express identifies error middleware by its four-argument signature.
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
    const quotaError = subscriptionQuotaError(error);
    if (quotaError) return res.status(409).set('Cache-Control','no-store').json({success:false,error:quotaError});
    console.error('API request failed:', error.message);
    if (error.cause?.code) {
        console.error('Database error code:', error.cause.code);
    }
    res.status(500).json({
        success: false,
        error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: 'An unexpected server error occurred.',
        },
    });
});

export default app;
