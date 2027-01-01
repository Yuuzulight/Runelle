    if (net_budget.end) {
        if (!net_remaining()) return NULL;
        /* Only strict address literals may skip bounded name-service jobs.
         * Keep the caller's family and type, including mismatches. Neither
         * host nor service can fall through to a name lookup on this path. */
        struct in_addr v4;
        struct in6_addr v6;
        if (strlen(host) > 45 || (inet_pton(AF_INET, host, &v4) != 1 &&
                                  inet_pton(AF_INET6, host, &v6) != 1))
            return net_timed_query(host, service, &hints);
        hints.ai_flags |= AI_NUMERICHOST;
        int rc = getaddrinfo(host, service, &hints, &list);
        int remaining = net_remaining();
        if (rc) return NULL;
        if (!remaining) {
            if (list) freeaddrinfo(list);
            return NULL;
        }
        return list;
    }
