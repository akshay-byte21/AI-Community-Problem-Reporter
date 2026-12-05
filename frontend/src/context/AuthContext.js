import React, { createContext, useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';

// Bypass localtunnel warning screen
axios.defaults.headers.common['Bypass-Tunnel-Reminder'] = 'true';
axios.defaults.headers.common['User-Agent'] = 'axios/0.21.1';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [userToken, setUserToken] = useState(null);
  const [userData, setUserData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  const API_URL = 'https://ai-community-problem-reporter.onrender.com';

  const getSecurityQuestion = async (identifier) => {
    try {
      const res = await axios.post(`${API_URL}/get-security-question`, { identifier });
      return { success: true, question: res.data.question };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Failed to fetch security question' };
    }
  };

  const verifySecurityAnswer = async (identifier, answer) => {
    try {
      const res = await axios.post(`${API_URL}/verify-security-answer`, { identifier, answer });
      return { success: true, message: res.data.message };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Verification failed' };
    }
  };

  const resetPassword = async (identifier, newPassword) => {
    try {
      const res = await axios.post(`${API_URL}/reset-password`, { identifier, newPassword });
      return { success: true, message: res.data.message };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Password reset failed' };
    }
  };

  const checkPhoneExists = async (phone) => {
    try {
      const res = await axios.post(`${API_URL}/check-phone`, { phone });
      return { exists: !!res.data.exists };
    } catch (e) {
      if (e.response?.status === 409) {
        return { exists: true, message: e.response?.data?.error || 'Phone number already existed' };
      }
      return { exists: false };
    }
  };

  const sendEmailOtp = async (email, phone = '') => {
    try {
      const res = await axios.post(`${API_URL}/send-email-otp`, { email, phone });
      return { success: true, message: res.data.message };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Failed to send verification OTP.' };
    }
  };

  const verifyEmailOtp = async (email, otp) => {
    try {
      const res = await axios.post(`${API_URL}/verify-email-otp`, { email, otp });
      return {
        success: true,
        message: res.data.message,
        emailVerificationToken: res.data.emailVerificationToken,
      };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Invalid or expired OTP.' };
    }
  };

  const login = async (identifier, password) => {
    try {
      const res = await axios.post(`${API_URL}/login`, { identifier, password });
      const token = res.data.token;
      setUserToken(token);
      await AsyncStorage.setItem('userToken', token);
      return { success: true };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Network error: Cannot reach server.' };
    }
  };

  const register = async (identifier, email, emailVerificationToken, password, securityQuestion, securityAnswer) => {
    try {
      await axios.post(`${API_URL}/register`, {
        identifier,
        email,
        emailVerificationToken,
        password,
        securityQuestion,
        securityAnswer,
      });
      return { success: true };
    } catch (e) {
      console.error(e);
      return { success: false, message: e.response?.data?.error || 'Account creation failed.' };
    }
  };

  const logout = async () => {
    setUserToken(null);
    setUserData(null);
    await AsyncStorage.removeItem('userToken');
  };

  const isLoggedIn = async () => {
    try {
      setIsLoading(true);
      let token = await AsyncStorage.getItem('userToken');
      if (token) {
        try {
          const res = await axios.get(`${API_URL}/user`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          setUserToken(token);
          setUserData(res.data);
        } catch (err) {
          if (err.response && (err.response.status === 401 || err.response.status === 403)) {
            console.log('Token expired or invalid, logging out automatically');
            setUserToken(null);
            setUserData(null);
            await AsyncStorage.removeItem('userToken');
          } else {
            console.log('Network error on startup, keeping token alive');
            setUserToken(token);
          }
        }
      } else {
        setUserToken(null);
      }
      setIsLoading(false);
    } catch (e) {
      console.error(e);
      setIsLoading(false);
    }
  };

  useEffect(() => {
    isLoggedIn();
  }, []);

  return (
    <AuthContext.Provider
      value={{
        login,
        logout,
        register,
        checkPhoneExists,
        sendEmailOtp,
        verifyEmailOtp,
        getSecurityQuestion,
        verifySecurityAnswer,
        resetPassword,
        userToken,
        userData,
        isLoading,
        API_URL,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
