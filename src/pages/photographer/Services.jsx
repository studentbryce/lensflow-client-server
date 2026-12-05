import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiGetPhotographerServices } from "../../services/photographerServicesApi";
import "./Services.css";

function ServiceSkeleton() {
  return (
    <article className="service-card service-card-skeleton" aria-hidden="true">
      <div className="service-card-top service-skeleton-image" />
      <div className="service-card-content">
        <span className="service-skeleton-line service-skeleton-line--title" />
        <span className="service-skeleton-line service-skeleton-line--description" />
        <span className="service-skeleton-line service-skeleton-line--description-short" />
        <div className="service-details">
          {Array.from({ length: 3 }, (_, index) => (
            <div className="service-detail" key={index}>
              <span className="service-skeleton-line service-skeleton-line--detail-label" />
              <span className="service-skeleton-line service-skeleton-line--detail-value" />
            </div>
          ))}
        </div>
      </div>
      <div className="service-card-footer">
        <span className="service-skeleton-line service-skeleton-line--action" />
      </div>
    </article>
  );
}

export default function Services() {
  const navigate = useNavigate();

  const [services, setServices] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchServices();
  }, []);

  async function fetchServices() {
    setLoading(true);
    setError("");

    try {
      const { data } = await apiGetPhotographerServices();

      setServices(data || []);
    } catch (err) {
      console.error("Error loading services:", err);
      setError(err.message || "Unable to load services.");
    } finally {
      setLoading(false);
    }
  }

  const filteredServices = useMemo(() => {
    const search = searchTerm.trim().toLowerCase();

    return services.filter((service) => {
      const matchesSearch =
        !search ||
        service.name?.toLowerCase().includes(search) ||
        service.description?.toLowerCase().includes(search);

      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "active" && service.is_active) ||
        (statusFilter === "inactive" && !service.is_active);

      return matchesSearch && matchesStatus;
    });
  }, [services, searchTerm, statusFilter]);

  const activeCount = services.filter(
    (service) => service.is_active
  ).length;

  const inactiveCount = services.filter(
    (service) => !service.is_active
  ).length;

  function formatCurrency(amount) {
    return new Intl.NumberFormat("en-NZ", {
      style: "currency",
      currency: "NZD",
    }).format(amount || 0);
  }

  function formatDuration(minutes) {
    if (!minutes) return "—";

    if (minutes < 60) {
      return `${minutes} min`;
    }

    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;

    if (remainingMinutes === 0) {
      return `${hours} hr${hours !== 1 ? "s" : ""}`;
    }

    return `${hours} hr${hours !== 1 ? "s" : ""} ${remainingMinutes} min`;
  }

  function handleEdit(serviceId) {
    navigate(`/photographer/services/${serviceId}/edit`);
  }

  return (
    <div className="services-page" aria-busy={loading}>
      <header className="services-header">
        <div>
          <p className="page-eyebrow">LensFlow</p>

          <h1>Services</h1>

          <p className="page-description">
            Create and manage the photography services you offer to your clients.
          </p>
        </div>

        <button
          type="button"
          className="primary-button"
          onClick={() => navigate("/photographer/services/new")}
        >
          <span>+</span>
          New Service
        </button>
      </header>

      {!error && (loading || services.length > 0) && (
        <>
          <div className="services-summary">
            <div className="summary-card">
              <span className="summary-label">Total Services</span>
              <strong>{loading ? <span className="service-summary-skeleton-count service-summary-shimmer" /> : services.length}</strong>
            </div>

            <div className="summary-card">
              <span className="summary-label">Active</span>
              <strong>{loading ? <span className="service-summary-skeleton-count service-summary-shimmer" /> : activeCount}</strong>
            </div>

            <div className="summary-card">
              <span className="summary-label">Inactive</span>
              <strong>{loading ? <span className="service-summary-skeleton-count service-summary-shimmer" /> : inactiveCount}</strong>
            </div>
          </div>

          <div className="services-toolbar">
            <div className="service-search">
              <span className="search-icon">⌕</span>

              <input
                type="search"
                placeholder="Search services..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
              />
            </div>

            <div className="service-filters">
              <button
                type="button"
                className={statusFilter === "all" ? "filter-active" : ""}
                onClick={() => setStatusFilter("all")}
              >
                All
              </button>

              <button
                type="button"
                className={statusFilter === "active" ? "filter-active" : ""}
                onClick={() => setStatusFilter("active")}
              >
                Active
              </button>

              <button
                type="button"
                className={statusFilter === "inactive" ? "filter-active" : ""}
                onClick={() => setStatusFilter("inactive")}
              >
                Inactive
              </button>
            </div>

            <span className="results-count">
              {loading ? "Loading services…" : `${filteredServices.length} ${filteredServices.length === 1 ? "service" : "services"}`}
            </span>
          </div>
        </>
      )}

      {loading && (
        <section className="services-section" role="status" aria-label="Loading services">
          <div className="services-grid">
            <ServiceSkeleton />
            <ServiceSkeleton />
            <ServiceSkeleton />
          </div>
        </section>
      )}

      {!loading && error && (
        <div className="services-state error-state">
          <h2>Unable to load services</h2>

          <p>{error}</p>

          <button
            type="button"
            className="secondary-button"
            onClick={fetchServices}
          >
            Try Again
          </button>
        </div>
      )}

      {!loading && !error && services.length === 0 && (
        <div className="services-state empty-state">
          <div className="empty-icon">◇</div>

          <h2>No services yet</h2>

          <p>
            Create your first photography service to start offering packages
            to your clients.
          </p>

          <button
            type="button"
            className="primary-button"
            onClick={() => navigate("/photographer/services/new")}
          >
            <span>+</span>
            Create Your First Service
          </button>
        </div>
      )}

      {!loading &&
        !error &&
        services.length > 0 &&
        filteredServices.length === 0 && (
          <div className="services-state empty-state">
            <div className="empty-icon">⌕</div>

            <h2>No services found</h2>

            <p>
              No services match your current search or filter.
            </p>

            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setSearchTerm("");
                setStatusFilter("all");
              }}
            >
              Clear Filters
            </button>
          </div>
        )}

      {!loading &&
        !error &&
        filteredServices.length > 0 && (
          <section className="services-section">
            <div className="services-grid">
              {filteredServices.map((service) => (
                <article
                  className="service-card"
                  key={service.service_id}
                >
                  <div className="service-card-top">
                    <div className="service-image">
                      {service.image_url ? (
                        <img
                          src={service.image_url}
                           referrerPolicy="no-referrer"
                          alt={service.name}
                        />
                      ) : (
                        <span>✦</span>
                      )}
                    </div>

                    <span
                      className={`service-status ${
                        service.is_active
                          ? "status-active"
                          : "status-inactive"
                      }`}
                    >
                      {service.is_active ? "Active" : "Inactive"}
                    </span>
                  </div>

                  <div className="service-card-content">
                    <h2>{service.name}</h2>
                    {service.publicationPending&&<p role="status">Image publication awaiting reconciliation.</p>}
                    {service.r2Mode==='paused'&&<p role="status">Media changes paused.</p>}

                    <p className="service-description">
                      {service.description || "No description provided."}
                    </p>

                    <div className="service-details">
                      <div className="service-detail">
                        <span>Price</span>
                        <strong>
                          {formatCurrency(service.price)}
                        </strong>
                      </div>

                      <div className="service-detail">
                        <span>Duration</span>
                        <strong>
                          {formatDuration(service.duration_minutes)}
                        </strong>
                      </div>

                      <div className="service-detail">
                        <span>Deposit</span>
                        <strong>
                          {service.deposit_amount !== null &&
                          service.deposit_amount !== undefined
                            ? formatCurrency(service.deposit_amount)
                            : "None"}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="service-card-footer">
                    <button
                      type="button"
                      className="service-edit-button"
                      onClick={() => handleEdit(service.service_id)}
                    >
                      Edit Service
                      <span>→</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
    </div>
  );
}
