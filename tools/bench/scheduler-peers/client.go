// One goroutine per bounded loopback client, using Go's default scheduler.
package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"sync"
	"time"
)

type row struct {
	sum   int64
	times [3]int64
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func number(s string) int {
	if len(s) == 0 || len(s) > 5 {
		panic("expected one to five decimal digits")
	}
	v, err := strconv.ParseUint(s, 10, 16)
	check(err)
	return int(v)
}

func worker(address string, id int, ready chan<- net.Conn) row {
	deadline := time.Now().Add(3 * time.Second)
	dialer := net.Dialer{Deadline: deadline}
	conn, err := dialer.Dial("tcp4", address)
	check(err)
	check(conn.SetDeadline(deadline))
	var buf [1]byte
	exchange := func(value byte) byte {
		buf[0] = value
		n, err := conn.Write(buf[:])
		check(err)
		if n != 1 {
			panic(io.ErrShortWrite)
		}
		_, err = io.ReadFull(conn, buf[:])
		check(err)
		return buf[0]
	}
	if exchange(byte(id)) != 255 {
		panic("bad barrier acknowledgement")
	}
	if ready != nil {
		// Transfer close responsibility to the coordinator. Neither EOF
		// nor the overall task deadline counts as local cancellation.
		ready <- conn
		n, err := conn.Read(buf[:])
		if n != 0 || !errors.Is(err, net.ErrClosed) {
			panic(fmt.Sprintf("unexpected cancellation read: %d, %v", n, err))
		}
		return row{sum: -1}
	}

	r := row{sum: int64(id)}
	for seq := range r.times {
		begin := time.Now()
		value := byte(id + seq*64)
		reply := exchange(value)
		if reply != value^165 {
			panic("incorrect reply")
		}
		for j := int64(0); j < 64; j++ {
			r.sum = (r.sum*31 + int64(reply) + j) % 1000003
		}
		r.times[seq] = time.Since(begin).Nanoseconds()
	}
	check(conn.Close())
	return r
}

func main() {
	if len(os.Args) == 1 {
		return
	}
	if len(os.Args) != 4 {
		panic("expected PORT CLIENTS MODE")
	}
	port, n, mode := number(os.Args[1]), number(os.Args[2]), number(os.Args[3])
	if port == 0 || n < 1 || n > 64 || !(mode == 0 || mode == 1 && n == 1) {
		panic("invalid batch")
	}
	address := "127.0.0.1:" + strconv.Itoa(port)
	var ready chan net.Conn
	if mode == 1 {
		ready = make(chan net.Conn, 1)
	}
	rows := make([]row, n)
	var wg sync.WaitGroup
	start := time.Now()
	wg.Add(n)
	for i := range rows {
		go func(id int) {
			defer wg.Done()
			rows[id] = worker(address, id, ready)
		}(i)
	}
	if ready != nil {
		select {
		case conn := <-ready:
			time.Sleep(15 * time.Millisecond)
			check(conn.Close())
		case <-time.After(2 * time.Second):
			panic("cancellation handshake timeout")
		}
	}
	wg.Wait()
	fmt.Println(time.Since(start).Nanoseconds())
	for id, r := range rows {
		fmt.Println(id)
		fmt.Println(r.sum)
		if mode == 0 {
			for _, ns := range r.times {
				fmt.Println(ns)
			}
		}
	}
}
