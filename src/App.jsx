import {
  BrowserRouter,
  Routes,
  Route
} from "react-router-dom";

import './App.css';

import Home from "./pages/public/Home";
import Login from "./pages/public/Login";
import SignUp from "./pages/public/SignUp";
import PhotographerSignUp from "./pages/public/PhotographerSignUp";
import ForgotPassword from "./pages/public/ForgotPassword";
import ResetPassword from "./pages/public/ResetPassword";
import PhotographerWebsite from "./pages/public/PhotographerWebsite";

import AppLayout from "./layouts/AppLayout";
import AdminPortal from "./pages/admin/AdminPortal";

import PhotographerDashboard from "./pages/photographer/Dashboard";
import PhotographerBookings from "./pages/photographer/Bookings";
import PhotographerBookingDetails from "./pages/photographer/BookingDetails";
import PhotographerNewBooking from "./pages/photographer/NewBooking";
import PhotographerCalendar from "./pages/photographer/Calendar";
import PhotographerClients from "./pages/photographer/Clients";
import PhotographerEditClient from "./pages/photographer/EditClient";
import PhotographerClientProfile from "./pages/photographer/ClientProfile";
import PhotographerServices from "./pages/photographer/Services";
import PhotographerNewService from "./pages/photographer/NewService";
import PhotographerEditService from "./pages/photographer/EditService";
import PhotographerInvoices from "./pages/photographer/Invoices";
import PhotographerNewInvoice from "./pages/photographer/NewInvoice";
import PhotographerEditInvoice from "./pages/photographer/EditInvoice";
import PhotographerInvoiceDetails from "./pages/photographer/InvoiceDetails";
import PhotographerGalleries from "./pages/photographer/Galleries";
import PhotographerNewGallery from "./pages/photographer/NewGallery";
import PhotographerEditGallery from "./pages/photographer/EditGallery";
import PhotographerGalleryDetails from "./pages/photographer/GalleryDetails";
import PhotographerPortfolio from "./pages/photographer/Portfolio";
import PhotographerNewPortfolioItem from "./pages/photographer/NewPortfolioItem";
import PhotographerWebsiteBuilder from "./pages/photographer/WebsiteBuilder";
import PhotographerMessages from "./pages/photographer/Messages";
import PhotographerSettings from "./pages/photographer/Settings";
import PhotographerSubscription from "./pages/photographer/Subscription";
import PhotographerReviews from "./pages/photographer/Reviews";


import ClientDashboard from "./pages/client/Dashboard";
import ClientBookings from "./pages/client/Bookings";
import ClientBookingsDetails from "./pages/client/BookingsDetails";
import ClientNewBooking from "./pages/client/NewBooking";
import ClientInvoices from "./pages/client/Invoices";
import ClientGalleries from "./pages/client/Galleries";
import ClientGalleryDetails from "./pages/client/GalleryDetails";
import ClientMessages from "./pages/client/Messages";
import ClientReviews from "./pages/client/Reviews";
import ClientProfile from "./pages/client/Profile";

import ConfirmationProvider from "./components/ConfirmationProvider";
import ProtectedRoute from "./components/ProtectedRoute";
import RoleRoute from "./components/RoleRoute";

export default function App() {
  return (
    <BrowserRouter>
      <ConfirmationProvider>

      <Routes>

        {/* =========================
            PUBLIC ROUTES
        ========================== */}

        <Route path="/" element={<Home />} />

        <Route path="/login" element={<Login />} />
        {/* Dedicated administrator gate; no photographer/client profile required. */}
        <Route path="/admin" element={<AdminPortal />} />
        <Route path="/signup" element={<SignUp />} />
        <Route path="/signup/photographer" element={<PhotographerSignUp />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />

        <Route
          path="/:photographerSlug"
          element={<PhotographerWebsite />}
        />


        {/* =========================
            AUTHENTICATED APPLICATION
        ========================== */}

        <Route element={<ProtectedRoute />}>


          {/* =========================
              PHOTOGRAPHER PORTAL
          ========================== */}

          <Route
            element={
              <RoleRoute allowedRole="photographer" />
            }
          >

            <Route
              path="/photographer"
              element={<AppLayout />}
            >

              <Route
                index
                element={<PhotographerDashboard />}
              />

              <Route
                path="bookings"
                element={<PhotographerBookings />}
              />

              <Route
                path="/photographer/bookings/:booking_id"
                element={<PhotographerBookingDetails />} />

              <Route
                path="/photographer/bookings/new"
                element={<PhotographerNewBooking />}
              />

              <Route
                path="calendar"
                element={<PhotographerCalendar />}
              />

              <Route
                path="clients"
                element={<PhotographerClients />}
              />

              <Route
                path="/photographer/clients/:client_id/edit"
                element={<PhotographerEditClient />}
              />

              <Route
                path="/photographer/clients/:client_id"
                element={<PhotographerClientProfile />}
              />

              <Route
                path="services"
                element={<PhotographerServices />}
              />

              <Route
                path="/photographer/services/new"
                element={<PhotographerNewService />}
              />

              <Route
                path="/photographer/services/:service_id/edit"
                element={<PhotographerEditService />}
              />

              <Route
                path="invoices"
                element={<PhotographerInvoices />}
              />

              <Route
                path="/photographer/invoices/new"
                element={<PhotographerNewInvoice />}
              />

              <Route
                path="/photographer/invoices/:invoice_id"
                element={<PhotographerInvoiceDetails />}
              />

              <Route
                path="/photographer/invoices/:invoice_id/edit"
                element={<PhotographerEditInvoice />}
              />

              <Route
                path="galleries"
                element={<PhotographerGalleries />}
              />

              <Route
                path="/photographer/galleries/new"
                element={<PhotographerNewGallery />}
              />

              <Route
                path="/photographer/galleries/:gallery_id"
                element={<PhotographerGalleryDetails />}
              />

              <Route
                path="/photographer/galleries/:gallery_id/edit"
                element={<PhotographerEditGallery />}
              />

              <Route
                path="portfolio"
                element={<PhotographerPortfolio />}
              />

              <Route
                path="portfolio/new"
                element={<PhotographerNewPortfolioItem />}
              />

              <Route
                path="website"
                element={<PhotographerWebsiteBuilder />}
              />

              <Route
                path="messages"
                element={<PhotographerMessages />}
              />

              <Route
                path="settings"
                element={<PhotographerSettings />}
              />

              <Route path="subscription" element={<PhotographerSubscription />} />

              <Route
                path="reviews"
                element={<PhotographerReviews />}
              />

            </Route>

          </Route>


          {/* =========================
              CLIENT PORTAL
          ========================== */}

          <Route
            element={
              <RoleRoute allowedRole="client" />
            }
          >

            <Route
              path="/client"
              element={<AppLayout />}
            >

              <Route
                index
                element={<ClientDashboard />}
              />

              <Route
                path="bookings"
                element={<ClientBookings />}
              />

              <Route path="bookings/new" element={<ClientNewBooking />} />
              <Route path="bookings/:booking_id" element={<ClientBookingsDetails />} />

              <Route
                path="invoices"
                element={<ClientInvoices />}
              />

              <Route
                path="invoices/:invoice_id"
                element={<ClientInvoices />}
              />

              <Route
                path="galleries"
                element={<ClientGalleries />}
              />

              <Route
                path="galleries/:gallery_id"
                element={<ClientGalleryDetails />}
              />

              <Route
                path="messages"
                element={<ClientMessages />}
              />

              <Route
                path="reviews"
                element={<ClientReviews />}
              />

              <Route
                path="profile"
                element={<ClientProfile />}
              />

            </Route>

          </Route>

        </Route>

      </Routes>

      </ConfirmationProvider>
    </BrowserRouter>
  );
}
